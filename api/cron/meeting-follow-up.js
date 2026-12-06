// Vercel Cron target — see the "crons" entry in vercel.json (runs daily).
// Three related follow-ups between an employer and a candidate:
//   1. the "how did it go?" email to the employer 7 days after they
//      clicked "Book a meeting" on the candidate's public profile
//      (src/pages/candidate/PublicProfile.jsx — there's no Calendly
//      webhook telling us a meeting actually happened, so the click
//      itself is the trigger)
//   2. a second "just checking in" email to the employer 14 days after
//      they clicked "Still in progress" on (1), if no hire has been
//      confirmed for that pair by then
//   3. a "keep going" nudge to the candidate 7 days after either side
//      signals the hire isn't confirmed yet (employer says "still
//      deciding", or the candidate says "not yet" to the
//      hire-confirmation email)
// Same runtime shape as the other cron handlers (GET-only, no request
// body) since Vercel Cron issues a plain GET request.

import { sendEmail } from '../_lib/resend.js'
import { renderEmailHtml, SITE_URL } from '../_lib/email-template.js'
import { getServiceClient, unwrap, getCandidateContact, getEmployerContact } from '../_lib/db.js'
import { isCronEmailPaused } from '../_lib/cronEmailPause.js'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

async function sendMeetingFollowUps(supabase) {
  // scheduled_at is no longer an actual meeting time from Calendly, it's
  // stamped at click time as "now + 7 days" (src/pages/candidate/
  // PublicProfile.jsx's handleBookMeeting), so it already IS the send
  // time. No extra offset needed here, just "has that moment arrived yet".
  const now = new Date().toISOString()
  const meetings = unwrap(
    await supabase.from('meetings').select('id, employer_id, candidate_id').eq('follow_up_sent', false).lte('scheduled_at', now),
  )

  let sent = 0
  for (const meeting of meetings) {
    // Claims the send atomically before sending — conditioned on
    // follow_up_sent still being false, so two overlapping runs of this
    // cron can't both send the same "did you connect" email.
    const { data: claimed } = await supabase
      .from('meetings')
      .update({ follow_up_sent: true })
      .eq('id', meeting.id)
      .eq('follow_up_sent', false)
      .select('id')
      .maybeSingle()
    if (!claimed) continue

    const [{ email: employerEmail }, { fullName: candidateName }] = await Promise.all([
      getEmployerContact(supabase, meeting.employer_id),
      getCandidateContact(supabase, meeting.candidate_id),
    ])

    await sendEmail({
      type: 'meeting-follow-up',
      to: employerEmail,
      subject: `Did you connect with ${candidateName}?`,
      html: renderEmailHtml({
        heading: 'Checking in',
        bodyText: `You recently showed interest in ${candidateName} on Mellow. We wanted to check in, did you get a chance to connect with them?`,
        ctaLabel: 'We made a hire',
        ctaUrl: `${SITE_URL}/hire-confirmed?candidate=${meeting.candidate_id}&employer=${meeting.employer_id}`,
        secondaryCtaLabel: 'Still in progress',
        secondaryCtaUrl: `${SITE_URL}/still-deciding?candidate=${meeting.candidate_id}&employer=${meeting.employer_id}`,
        // Same /not-this-time page and "not_this_time" outcome action as the
        // second follow-up's own "Not this time" button (see
        // sendSecondFollowUps below and api/meeting-outcome.js) — reusing it
        // here rather than a new action means clicking this also naturally
        // skips the second follow-up entirely: sendSecondFollowUps only
        // ever selects meetings with still_in_progress_at set, which this
        // path never touches.
        extraCtaLabel: "We didn't connect",
        extraCtaUrl: `${SITE_URL}/not-this-time?candidate=${meeting.candidate_id}&employer=${meeting.employer_id}`,
        illustration: 'Collaborate2.png',
      }),
    })

    sent += 1
  }
  return sent
}

async function sendSecondFollowUps(supabase) {
  const cutoff = new Date(Date.now() - 14 * DAY_MS).toISOString()
  const meetings = unwrap(
    await supabase
      .from('meetings')
      .select('id, employer_id, candidate_id')
      .eq('second_followup_sent', false)
      .not('still_in_progress_at', 'is', null)
      .lte('still_in_progress_at', cutoff),
  )

  let sent = 0
  for (const meeting of meetings) {
    // Explicitly required: don't send if a hire has already been
    // confirmed for this pair.
    const { data: hire, error: hireErr } = await supabase
      .from('hires')
      .select('id')
      .eq('employer_id', meeting.employer_id)
      .eq('candidate_id', meeting.candidate_id)
      .maybeSingle()
    if (hireErr) throw new Error(hireErr.message)
    if (hire) {
      unwrap(await supabase.from('meetings').update({ second_followup_sent: true }).eq('id', meeting.id))
      continue
    }

    // Claims the send atomically before sending — conditioned on
    // second_followup_sent still being false, so two overlapping runs of
    // this cron can't both send the same follow-up.
    const { data: claimed } = await supabase
      .from('meetings')
      .update({ second_followup_sent: true })
      .eq('id', meeting.id)
      .eq('second_followup_sent', false)
      .select('id')
      .maybeSingle()
    if (!claimed) continue

    const [{ email: employerEmail }, { fullName: candidateName }] = await Promise.all([
      getEmployerContact(supabase, meeting.employer_id),
      getCandidateContact(supabase, meeting.candidate_id),
    ])

    await sendEmail({
      type: 'meeting-second-follow-up',
      to: employerEmail,
      subject: `Any updates on ${candidateName}?`,
      html: renderEmailHtml({
        heading: 'Just checking in',
        bodyText: `We wanted to follow up, did you end up connecting with ${candidateName}? We would love to know how things progressed.`,
        ctaLabel: 'We made a hire',
        ctaUrl: `${SITE_URL}/hire-confirmed?candidate=${meeting.candidate_id}&employer=${meeting.employer_id}`,
        secondaryCtaLabel: 'Not this time',
        secondaryCtaUrl: `${SITE_URL}/not-this-time?candidate=${meeting.candidate_id}&employer=${meeting.employer_id}`,
        illustration: 'thinking2.png',
      }),
    })

    sent += 1
  }
  return sent
}

async function sendTalentNudges(supabase) {
  const cutoff = new Date(Date.now() - 7 * DAY_MS).toISOString()
  const meetings = unwrap(
    await supabase
      .from('meetings')
      .select('id, employer_id, candidate_id')
      .eq('talent_nudge_sent', false)
      .not('outcome_recorded_at', 'is', null)
      .lte('outcome_recorded_at', cutoff),
  )

  let sent = 0
  for (const meeting of meetings) {
    // Guards against nudging a candidate who did end up getting hired by
    // this same employer through a later conversation after all.
    const { data: hire, error: hireErr } = await supabase
      .from('hires')
      .select('id')
      .eq('employer_id', meeting.employer_id)
      .eq('candidate_id', meeting.candidate_id)
      .maybeSingle()
    if (hireErr) throw new Error(hireErr.message)
    if (hire) {
      unwrap(await supabase.from('meetings').update({ talent_nudge_sent: true }).eq('id', meeting.id))
      continue
    }

    // Claims the send atomically before sending — conditioned on
    // talent_nudge_sent still being false, so two overlapping runs of this
    // cron can't both send the same nudge.
    const { data: claimed } = await supabase
      .from('meetings')
      .update({ talent_nudge_sent: true })
      .eq('id', meeting.id)
      .eq('talent_nudge_sent', false)
      .select('id')
      .maybeSingle()
    if (!claimed) continue

    const { email } = await getCandidateContact(supabase, meeting.candidate_id)

    await sendEmail({
      type: 'talent-nudge',
      to: email,
      subject: 'Keep going',
      html: renderEmailHtml({
        heading: 'Keep going',
        bodyText: 'Keep going. Your profile is live and employers are still finding you. Stay active and keep your profile updated.',
        ctaLabel: 'View my dashboard',
        ctaUrl: `${SITE_URL}/dashboard`,
        signOff: true,
        illustration: 'Easy_stuff.png',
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

  // TEMPORARY NUDGE/REMINDER PAUSE (api/_lib/cronEmailPause.js) — lapses by
  // itself at 2026-12-06 23:00 UTC. To re-enable early, delete this block.
  if (isCronEmailPaused()) {
    res.statusCode = 200
    res.end(JSON.stringify({ success: true, paused: true }))
    return
  }

  const supabase = getServiceClient()

  try {
    const [followUpsSent, secondFollowUpsSent, nudgesSent] = await Promise.all([
      sendMeetingFollowUps(supabase),
      sendSecondFollowUps(supabase),
      sendTalentNudges(supabase),
    ])
    res.statusCode = 200
    res.end(JSON.stringify({ success: true, followUpsSent, secondFollowUpsSent, nudgesSent }))
  } catch (err) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: err.message }))
  }
}
