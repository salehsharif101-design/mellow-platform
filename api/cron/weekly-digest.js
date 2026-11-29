// Vercel Cron target — see the "crons" entry in vercel.json (06:00 UTC every
// Sunday, 09:00 Bahrain time). Sends both the talent "search summary" and
// the employer "hiring update" digest in one run, since they're on the same
// schedule and each is a cheap per-row loop — same runtime shape as
// api/cron/profile-view-digest.js (GET-only, no request body).

import { sendEmail } from '../_lib/resend.js'
import { renderEmailHtml, SITE_URL } from '../_lib/email-template.js'
import { getServiceClient, unwrap, getCandidateContact, getEmployerEmails, getEmployerMessageUserIds } from '../_lib/db.js'
import { isCronEmailPaused } from '../_lib/cronEmailPause.js'

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
// A cron misfire (retried run, manual re-trigger) shouldn't double-send —
// guard against re-sending to anyone digested in the last 5 days rather than
// requiring an exact 7-day gap. Needs real slack below 7 days: an earlier
// off-schedule send (a manual trigger during testing, a late-running cron)
// leaves last_*_digest_sent_at short of a full week before the next real
// Sunday run, and a too-tight guard (6 days came within hours of doing this
// in production) silently swallows that week's legitimate send with no
// error anywhere — exactly what happened to the employer digest.
const DEDUP_GUARD_MS = 5 * 24 * 60 * 60 * 1000

// Same loose word-overlap match as src/lib/roleFormat.js's
// roleMatchesCandidate — duplicated here since api/ functions run as
// standalone serverless bundles and don't share code with src/.
function roleMatches(role, candidateSkills, candidateJobTitle) {
  const haystack = [role.title, role.typical_roles].filter(Boolean).join(' ').toLowerCase()
  if (!haystack) return false
  const needles = [...(candidateSkills || []), candidateJobTitle].filter(Boolean).map((s) => s.toLowerCase().trim())
  return needles.some((needle) => {
    if (needle.length < 3) return false
    if (haystack.includes(needle)) return true
    return needle.split(/\s+/).some((word) => word.length >= 3 && haystack.includes(word))
  })
}

async function sendTalentDigests(supabase, since) {
  // is_live only — a candidate who signed up but never finished onboarding
  // (or never uploaded their video) isn't visible on the platform yet, so a
  // digest of views/matches/updates has nothing relevant to say to them.
  const candidates = unwrap(
    await supabase
      .from('candidate_profiles')
      .select('id, skills, job_title, last_weekly_digest_sent_at')
      .eq('is_live', true),
  )
  if (candidates.length === 0) return 0

  const [{ data: recentViews }, { data: recentRoles }, { data: statusUpdates }] = await Promise.all([
    supabase.from('profile_views').select('candidate_id').gte('viewed_at', since),
    supabase.from('roles').select('id, title, employer_profiles(typical_roles)').eq('is_active', true).gte('created_at', since),
    supabase.from('applications').select('candidate_id').in('status', ['reviewing', 'shortlisted']).gte('status_changed_at', since),
  ])

  const viewCountByCandidate = new Map()
  for (const v of recentViews || []) viewCountByCandidate.set(v.candidate_id, (viewCountByCandidate.get(v.candidate_id) || 0) + 1)

  const updateCountByCandidate = new Map()
  for (const a of statusUpdates || []) updateCountByCandidate.set(a.candidate_id, (updateCountByCandidate.get(a.candidate_id) || 0) + 1)

  const roles = (recentRoles || []).map((r) => ({ title: r.title, typical_roles: r.employer_profiles?.typical_roles }))

  const dedupCutoffIso = new Date(Date.now() - DEDUP_GUARD_MS).toISOString()

  let sent = 0
  for (const candidate of candidates) {
    if (candidate.last_weekly_digest_sent_at && Date.now() - new Date(candidate.last_weekly_digest_sent_at).getTime() < DEDUP_GUARD_MS) {
      continue
    }

    const profileViews = viewCountByCandidate.get(candidate.id) || 0
    const statusUpdateCount = updateCountByCandidate.get(candidate.id) || 0
    const matchingRoles = roles.filter((r) => roleMatches(r, candidate.skills, candidate.job_title)).length

    if (profileViews === 0 && statusUpdateCount === 0 && matchingRoles === 0) continue

    // Claims this week's digest atomically before sending — re-checked
    // against the same dedup cutoff used above, but as a database-level
    // conditional update rather than the in-memory read above, which two
    // overlapping runs of this cron could both have passed before either
    // one's write lands. This is the exact race the DEDUP_GUARD_MS comment
    // above describes already happening once in production.
    const { data: claimed } = await supabase
      .from('candidate_profiles')
      .update({ last_weekly_digest_sent_at: new Date().toISOString() })
      .eq('id', candidate.id)
      .or(`last_weekly_digest_sent_at.is.null,last_weekly_digest_sent_at.lt.${dedupCutoffIso}`)
      .select('id')
      .maybeSingle()
    if (!claimed) continue

    const parts = []
    if (profileViews > 0) parts.push(`${profileViews} employer${profileViews === 1 ? '' : 's'} viewed your profile`)
    if (matchingRoles > 0) parts.push(`${matchingRoles} new role${matchingRoles === 1 ? '' : 's'} matched your skills`)
    if (statusUpdateCount > 0) parts.push(`${statusUpdateCount} application update${statusUpdateCount === 1 ? '' : 's'}`)
    const summary = parts.length > 0 ? `${parts.join(', ')}.` : ''

    const { email } = await getCandidateContact(supabase, candidate.id)

    await sendEmail({
      to: email,
      subject: 'Your Mellow week in review',
      html: renderEmailHtml({
        heading: 'Here is what happened this week',
        bodyText: `${summary} Keep your profile updated and your next opportunity could be one view away.`,
        ctaLabel: 'View my dashboard',
        ctaUrl: `${SITE_URL}/dashboard`,
        signOff: true,
        illustration: 'Collaborate2.png',
      }),
    })

    sent += 1
  }
  return sent
}

async function sendEmployerDigests(supabase, since) {
  // Completed onboarding only — an employer who signed up but never finished
  // isn't set up on the platform yet, so a digest of applicants/messages/views
  // has nothing relevant to say to them.
  const employers = unwrap(
    await supabase
      .from('employer_profiles')
      .select('id, user_id, last_weekly_digest_sent_at')
      .not('onboarding_completed_at', 'is', null),
  )
  if (employers.length === 0) return 0

  // Candidates who went live this week and are actually visible in the talent
  // feed (open to opportunities, intro video uploaded) — the pool each
  // employer's "matched candidates" count is drawn from.
  const newCandidates = unwrap(
    await supabase
      .from('candidate_profiles')
      .select('id, skills')
      .eq('is_live', true)
      .eq('is_open_to_opportunities', true)
      .not('intro_video_url', 'is', null)
      .gte('went_live_at', since),
  )

  const dedupCutoffIso = new Date(Date.now() - DEDUP_GUARD_MS).toISOString()

  let sent = 0
  for (const employer of employers) {
    if (employer.last_weekly_digest_sent_at && Date.now() - new Date(employer.last_weekly_digest_sent_at).getTime() < DEDUP_GUARD_MS) {
      continue
    }

    // The whole team's inbox, not just the owner's — a company whose team
    // members do the actual messaging used to get a digest reporting zero
    // messages regardless of how much was actually happening.
    const teamUserIds = await getEmployerMessageUserIds(supabase, employer.id)

    const [{ count: newApplicants }, { count: messagesThisWeek }, { count: unreadMessages }, { count: companyViews }] = await Promise.all([
      supabase
        .from('applications')
        .select('id, roles!inner(employer_id)', { count: 'exact', head: true })
        .eq('roles.employer_id', employer.id)
        .gte('applied_at', since),
      supabase
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .in('recipient_id', teamUserIds)
        .gte('sent_at', since),
      supabase
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .in('recipient_id', teamUserIds)
        .is('read_at', null),
      supabase.from('company_views').select('id', { count: 'exact', head: true }).eq('employer_id', employer.id).gte('viewed_at', since),
    ])

    // A new candidate counts once if their skills overlap the required_skills
    // of any of this employer's active roles — the same exact-skill signal
    // as src/lib/roleFormat.js's countMatchedSkills.
    const openRoles = unwrap(await supabase.from('roles').select('required_skills').eq('employer_id', employer.id).eq('is_active', true))
    const requiredSkills = new Set(openRoles.flatMap((r) => r.required_skills || []).map((s) => s.toLowerCase()))
    const matchedCandidates = newCandidates.filter((c) => (c.skills || []).some((s) => requiredSkills.has(s.toLowerCase()))).length

    if ((newApplicants || 0) === 0 && (messagesThisWeek || 0) === 0 && (companyViews || 0) === 0 && matchedCandidates === 0) continue

    const parts = []
    if (newApplicants > 0) parts.push(`${newApplicants} new applicant${newApplicants === 1 ? '' : 's'} across all roles`)
    if (matchedCandidates > 0) parts.push(`${matchedCandidates} new candidate${matchedCandidates === 1 ? '' : 's'} matched your open roles`)
    if (unreadMessages > 0) parts.push(`${unreadMessages} unread message${unreadMessages === 1 ? '' : 's'}`)
    if (companyViews > 0) parts.push(`${companyViews} talent${companyViews === 1 ? '' : 's'} viewed your company profile`)
    const summary = parts.length > 0 ? `${parts.join(', ')}.` : ''

    const emails = await getEmployerEmails(supabase, employer.id)
    if (emails.length === 0) continue

    // Claims this week's digest atomically before sending — see the
    // matching comment in sendTalentDigests above for why this needs a
    // database-level conditional update, not just the in-memory read above.
    const { data: claimed } = await supabase
      .from('employer_profiles')
      .update({ last_weekly_digest_sent_at: new Date().toISOString() })
      .eq('id', employer.id)
      .or(`last_weekly_digest_sent_at.is.null,last_weekly_digest_sent_at.lt.${dedupCutoffIso}`)
      .select('id')
      .maybeSingle()
    if (!claimed) continue

    await sendEmail({
      to: emails,
      subject: 'Your Mellow hiring update',
      html: renderEmailHtml({
        heading: 'Here is what happened this week',
        bodyText: `${summary} Log in to review your applicants, browse new talent and keep your pipeline moving.`,
        ctaLabel: 'View my dashboard',
        ctaUrl: `${SITE_URL}/employer/dashboard`,
        secondaryCtaLabel: 'Browse talent',
        secondaryCtaUrl: `${SITE_URL}/employer/talent`,
        signOff: true,
        illustration: 'Collaborate2.png',
      }),
    })

    sent += 1
  }
  return sent
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')

  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    res.statusCode = 401
    res.end(JSON.stringify({ error: 'Unauthorized' }))
    return
  }

  if (isCronEmailPaused()) {
    res.statusCode = 200
    res.end(JSON.stringify({ success: true, paused: true }))
    return
  }

  const supabase = getServiceClient()
  const since = new Date(Date.now() - SEVEN_DAYS_MS).toISOString()

  try {
    const [talentSent, employerSent] = await Promise.all([
      sendTalentDigests(supabase, since),
      sendEmployerDigests(supabase, since),
    ])

    res.statusCode = 200
    res.end(JSON.stringify({ success: true, talentDigestsSent: talentSent, employerDigestsSent: employerSent }))
  } catch (err) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: err.message }))
  }
}
