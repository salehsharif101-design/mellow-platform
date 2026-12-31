// "Mellow picks": who to pick for a role, and what happens to each pick.
// Used by api/admin.js (draft, approve) and api/recommendations.js (the
// employer's side). Picks live in role_recommendations (migration 0102). A role
// gets one batch, and nothing is sent without an approval on the admin page.
// Someone picked for one of a company's roles isn't picked for its others.

import { unwrap } from './db.js'
import { sendEmail } from './resend.js'
import { renderEmailHtml, SITE_URL } from './email-template.js'
import { escapeHtml } from './html.js'
import { locationBoost } from './locations.js'
import { calculateMatchScore } from '../../src/lib/matchScore.js'

const BATCH_SIZE = 10
// Fewer matches than this and nothing is drafted or sent.
const MIN_MATCHES = 5
const RECENT_SIGN_IN_MS = 30 * 24 * 60 * 60 * 1000
const PAGE = 1000

const CANDIDATE_SELECT =
  'id, user_id, username, full_name, job_title, headline, location, skills, availability, work_style, years_of_experience, created_at'

// Words in a role title that say nothing about the kind of work: seniority, job
// level and filler, so that any "manager" isn't a related title for every
// manager role.
const IGNORED_TITLE_WORDS = new Set([
  'senior', 'junior', 'lead', 'head', 'intern', 'and', 'the', 'for',
  'manager', 'director', 'officer', 'executive', 'specialist', 'associate', 'coordinator', 'assistant', 'creator', 'media',
])
const EARLY_TITLE = /\b(intern|internship|fresher|fresh graduate|trainee|student)\b/i

// Supabase returns at most 1000 rows a request.
async function fetchAll(query) {
  const rows = []
  for (let from = 0; ; from += PAGE) {
    const page = unwrap(await query().range(from, from + PAGE - 1))
    rows.push(...page)
    if (page.length < PAGE) return rows
  }
}

function words(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  )
}

function matchedSkills(candidate, role) {
  const theirs = new Set((candidate.skills || []).map((s) => s.toLowerCase()))
  return (role.required_skills || []).filter((s) => theirs.has(s.toLowerCase()))
}

// 2: more than a year's experience. 1: not said. 0: intern, student or fresher.
function experienceBand(candidate) {
  if (EARLY_TITLE.test(candidate.job_title || '') || candidate.years_of_experience === 'Less than 1 year') return 0
  return candidate.years_of_experience ? 2 : 1
}

// The matches among `candidates`, the solid ones first and each group best
// first. Solid means 3 or more of the role's skills, or 2 or more and a related
// job title or headline. A role with too few solid matches also takes people
// with a related title and 1 of its skills (`loosen` forces that on or off).
export function rankMatches(candidates, role, { workVideoIds = new Set(), recentUserIds = new Set(), loosen } = {}) {
  const titleWords = [...words(role.title)].filter((w) => w.length > 2 && !IGNORED_TITLE_WORDS.has(w))

  const scored = candidates
    .map((candidate) => {
      const theirWords = words(`${candidate.job_title || ''} ${candidate.headline || ''}`)
      return {
        candidate,
        title: titleWords.filter((w) => theirWords.has(w)).length,
        skills: matchedSkills(candidate, role).length,
        experience: experienceBand(candidate),
        location: locationBoost(candidate.location, role),
        video: workVideoIds.has(candidate.id) ? 1 : 0,
        recent: recentUserIds.has(candidate.user_id) ? 1 : 0,
      }
    })
  const bestFirst = (a, b) =>
    b.title - a.title ||
    b.skills - a.skills ||
    b.experience - a.experience ||
    b.location - a.location ||
    b.video - a.video ||
    b.recent - a.recent ||
    String(b.candidate.created_at).localeCompare(String(a.candidate.created_at)) ||
    String(a.candidate.id).localeCompare(String(b.candidate.id))
  const isSolid = (m) => m.skills >= 3 || (m.skills >= 2 && m.title > 0)

  const solid = scored.filter(isSolid).sort(bestFirst)
  const looser =
    (loosen ?? solid.length < MIN_MATCHES)
      ? scored.filter((m) => !isSolid(m) && m.title > 0 && m.skills > 0).sort(bestFirst)
      : []
  return [...solid, ...looser].map((m) => m.candidate)
}

// The solid ones only.
const solidMatches = (candidates, role) => rankMatches(candidates, role, { loosen: false })

async function loadRole(supabase, roleId) {
  const role = unwrap(
    await supabase
      .from('roles')
      .select('id, employer_id, title, required_skills, work_style, location, is_active')
      .eq('id', roleId)
      .maybeSingle(),
  )
  if (!role) throw new Error('That role no longer exists.')
  return role
}

async function loadRows(supabase, roleId) {
  return fetchAll(() =>
    supabase
      .from('role_recommendations')
      .select('id, candidate_id, position, status, approved_at')
      .eq('role_id', roleId)
      .order('position'),
  )
}

// Live profiles that are open to employers, with a video.
async function loadCandidates(supabase, onlyIds) {
  return fetchAll(() => {
    let query = supabase
      .from('candidate_profiles')
      .select(CANDIDATE_SELECT)
      .eq('is_live', true)
      .eq('is_open_to_opportunities', true)
      .not('intro_video_url', 'is', null)
      .neq('intro_video_url', '')
      .or('availability.neq.Not available,availability.is.null')
    if (onlyIds) query = query.in('id', onlyIds)
    return query.order('id')
  })
}

// Who can be recommended for `role`, out of `candidates` and its company's
// applications and shortlists: minus anyone who applied to this role or was
// rejected by this company.
function poolFor(role, candidates, applications, shortlists) {
  const rejected = new Set([...applications, ...shortlists].filter((r) => r.status === 'rejected').map((r) => r.candidate_id))
  const applied = new Set(applications.filter((a) => a.role_id === role.id).map((a) => a.candidate_id))
  const shortlisted = new Set(shortlists.map((s) => s.candidate_id))
  const open = candidates.filter((c) => !applied.has(c.id) && !rejected.has(c.id))
  return { open, openIds: new Set(open.map((c) => c.id)), shortlisted }
}

// The pool for one role. With `onlyIds`, only those candidates are looked up,
// which is all the employer's card needs.
async function loadPool(supabase, role, onlyIds) {
  const only = (query) => (onlyIds ? query.in('candidate_id', onlyIds) : query)
  const [candidates, applications, shortlists] = await Promise.all([
    loadCandidates(supabase, onlyIds),
    fetchAll(() =>
      only(
        supabase
          .from('applications')
          .select('candidate_id, role_id, status, roles!inner(employer_id)')
          .eq('roles.employer_id', role.employer_id),
      ).order('id'),
    ),
    fetchAll(() => only(supabase.from('shortlists').select('candidate_id, status').eq('employer_id', role.employer_id)).order('id')),
  ])
  return poolFor(role, candidates, applications, shortlists)
}

// Every pick made for any of a company's roles.
async function loadCompanyRows(supabase, employerId) {
  return fetchAll(() =>
    supabase
      .from('role_recommendations')
      .select('role_id, candidate_id, status, roles!inner(employer_id)')
      .eq('roles.employer_id', employerId)
      .order('id'),
  )
}

// Approved picks the employer still has to decide on, in the order picked.
function waitingRows(rows, pool) {
  return rows.filter((r) => r.status === 'waiting' && pool.openIds.has(r.candidate_id) && !pool.shortlisted.has(r.candidate_id))
}

// Who is still free to pick for a role: not picked for it before, and not in a
// draft or batch for another of the company's roles. (Someone taken out of
// another role's draft was never shown to the company, so they stay free.)
function unpicked(pool, roleId, companyRows) {
  const picked = new Set(companyRows.filter((r) => r.role_id === roleId || r.status !== 'removed').map((r) => r.candidate_id))
  return pool.open.filter((c) => !picked.has(c.id) && !pool.shortlisted.has(c.id))
}

// Matches still free to pick for a role. Whether the role is short of solid
// matches is judged counting the ones it has already picked, so that taking
// someone out of a full draft doesn't bring in weaker people.
function matchesFor(pool, role, companyRows, signals) {
  const free = unpicked(pool, role.id, companyRows)
  const own = new Set(companyRows.filter((r) => r.role_id === role.id).map((r) => r.candidate_id))
  const loosen = solidMatches([...free, ...pool.open.filter((c) => own.has(c.id))], role).length < MIN_MATCHES
  const matches = rankMatches(free, role, { ...signals, loosen })
  return { matches, looser: matches.length - solidMatches(free, role).length }
}

async function workVideoIds(supabase) {
  const videos = await fetchAll(() => supabase.from('candidate_videos').select('candidate_id').order('id'))
  return new Set(videos.map((v) => v.candidate_id))
}

async function recentSignIns(supabase) {
  const since = Date.now() - RECENT_SIGN_IN_MS
  const recent = new Set()
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: PAGE })
    if (error) throw new Error(error.message)
    data.users.forEach((u) => {
      if (Date.parse(u.last_sign_in_at) >= since) recent.add(u.id)
    })
    if (!data.nextPage || data.users.length === 0) return recent
  }
}

async function nextBest(supabase, role, pool) {
  const [companyRows, videos, recent] = await Promise.all([
    loadCompanyRows(supabase, role.employer_id),
    workVideoIds(supabase),
    recentSignIns(supabase),
  ])
  return matchesFor(pool, role, companyRows, { workVideoIds: videos, recentUserIds: recent }).matches
}

async function addToDraft(supabase, roleId, candidates, afterPosition) {
  if (candidates.length === 0) return
  unwrap(
    await supabase.from('role_recommendations').insert(
      candidates.map((c, i) => ({ role_id: roleId, candidate_id: c.id, position: afterPosition + i + 1 })),
    ),
  )
}

async function employerOwner(supabase, employerId) {
  const employer = unwrap(await supabase.from('employer_profiles').select('user_id, company_name').eq('id', employerId).single())
  const user = unwrap(await supabase.from('users').select('email').eq('id', employer.user_id).single())
  return { email: user.email, companyName: employer.company_name }
}

export function renderRecommendationEmail(roleId, roleTitle, count) {
  return {
    subject: `${count} ${roleTitle} candidates for you`,
    html: renderEmailHtml({
      heading: 'Mellow picks',
      bodyText: `We looked through our talent and picked ${count} people who fit your ${escapeHtml(roleTitle)} role. Watch their videos and shortlist the ones you like.`,
      ctaLabel: 'See your candidates',
      ctaUrl: `${SITE_URL}/employer/talent?recommended=${roleId}`,
      signOff: true,
      illustration: 'Collaborate2.png',
    }),
  }
}

// ── Admin ────────────────────────────────────────────────────────────────────

async function describeRole(supabase, roleId) {
  const role = await loadRole(supabase, roleId)
  const [owner, rows, companyRows, pool, videos] = await Promise.all([
    employerOwner(supabase, role.employer_id),
    loadRows(supabase, role.id),
    loadCompanyRows(supabase, role.employer_id),
    loadPool(supabase, role),
    workVideoIds(supabase),
  ])

  const draft = rows.filter((r) => r.status === 'draft')
  let people = []
  if (draft.length > 0) {
    people = unwrap(
      await supabase
        .from('candidate_profiles')
        .select(CANDIDATE_SELECT)
        .in('id', draft.map((r) => r.candidate_id)),
    )
  }
  const personById = new Map(people.map((p) => [p.id, p]))
  const solidIds = new Set(solidMatches(people, role).map((p) => p.id))
  const left = matchesFor(pool, role, companyRows)

  const approved = rows.filter((r) => r.approved_at && r.status !== 'removed')
  let sent = null
  if (approved.length > 0) {
    sent = { approvedAt: approved[0].approved_at, total: approved.length, waiting: 0, shortlisted: 0, skipped: 0 }
    approved.forEach((r) => {
      if (r.status === 'skipped') sent.skipped += 1
      else if (r.status === 'shortlisted' || pool.shortlisted.has(r.candidate_id)) sent.shortlisted += 1
      else if (pool.openIds.has(r.candidate_id)) sent.waiting += 1
    })
  }

  return {
    roleId: role.id,
    roleTitle: role.title,
    companyName: owner.companyName,
    recipient: owner.email,
    roleIsOpen: role.is_active,
    skillCount: (role.required_skills || []).length,
    matchesLeft: left.matches.length,
    looserLeft: left.looser,
    minMatches: MIN_MATCHES,
    draft: draft.map((row) => {
      const c = personById.get(row.candidate_id)
      return {
        candidateId: row.candidate_id,
        fullName: c?.full_name || null,
        username: c?.username || row.candidate_id,
        jobTitle: c?.job_title || null,
        location: c?.location || null,
        experience: c?.years_of_experience || null,
        matchedSkills: c ? matchedSkills(c, role) : [],
        looser: Boolean(c) && !solidIds.has(c.id),
        score: c ? calculateMatchScore(c, role) : null,
        hasWorkVideo: videos.has(row.candidate_id),
        available: pool.openIds.has(row.candidate_id) && !pool.shortlisted.has(row.candidate_id),
      }
    }),
    email: draft.length > 0 ? renderRecommendationEmail(role.id, role.title, draft.length) : null,
    sent,
  }
}

// One role in full: its draft with the email, or what happened to its batch.
export async function adminRecommendationRole(supabase, roleId) {
  return describeRole(supabase, roleId)
}

// A role is waiting for picks while it's open, has no draft or batch, and its
// company has never had a batch.
function isWaiting(role, picks) {
  const own = picks.filter((r) => r.role_id === role.id)
  const companyHadBatch = picks.some((r) => r.roles.employer_id === role.employer_id && r.approved_at)
  return role.is_active && !companyHadBatch && !own.some((r) => r.status === 'draft' || r.approved_at)
}

async function loadAllPicks(supabase) {
  return fetchAll(() =>
    supabase
      .from('role_recommendations')
      .select('role_id, candidate_id, status, approved_at, roles!inner(employer_id)')
      .order('id'),
  )
}

async function loadRoles(supabase) {
  return fetchAll(() =>
    supabase
      .from('roles')
      .select('id, employer_id, title, required_skills, work_style, location, is_active, created_at')
      .order('created_at', { ascending: false })
      .order('id'),
  )
}

// The number on the admin tab.
export async function waitingForPicks(supabase) {
  const [roles, picks] = await Promise.all([loadRoles(supabase), loadAllPicks(supabase)])
  return { count: roles.filter((role) => isWaiting(role, picks)).length }
}

// Every open role (and any other role with picks) with its number of matches,
// reading each table once however many roles there are.
export async function adminRecommendations(supabase) {
  const [roles, picks, employers, candidates, applications, shortlists] = await Promise.all([
    loadRoles(supabase),
    loadAllPicks(supabase),
    fetchAll(() => supabase.from('employer_profiles').select('id, company_name').order('id')),
    loadCandidates(supabase),
    fetchAll(() => supabase.from('applications').select('candidate_id, role_id, status, roles!inner(employer_id)').order('id')),
    fetchAll(() => supabase.from('shortlists').select('employer_id, candidate_id, status').order('id')),
  ])
  const companyNames = new Map(employers.map((e) => [e.id, e.company_name]))

  const listed = roles.filter((role) => role.is_active || picks.some((r) => r.role_id === role.id))
  return {
    minMatches: MIN_MATCHES,
    notifyEmailSet: Boolean(process.env.ADMIN_NOTIFY_EMAIL),
    roles: listed.map((role) => {
      const pool = poolFor(
        role,
        candidates,
        applications.filter((a) => a.roles?.employer_id === role.employer_id),
        shortlists.filter((s) => s.employer_id === role.employer_id),
      )
      const companyRows = picks.filter((r) => r.roles.employer_id === role.employer_id)
      const own = picks.filter((r) => r.role_id === role.id)
      const left = matchesFor(pool, role, companyRows)
      return {
        roleId: role.id,
        roleTitle: role.title,
        companyName: companyNames.get(role.employer_id) || 'Unnamed company',
        roleIsOpen: role.is_active,
        matches: left.matches.length,
        looser: left.looser,
        state: own.some((r) => r.approved_at) ? 'sent' : own.some((r) => r.status === 'draft') ? 'draft' : 'none',
        waiting: isWaiting(role, picks),
      }
    }),
  }
}

export async function draftRecommendations(supabase, roleId) {
  const role = await loadRole(supabase, roleId)
  if (!role.is_active) throw new Error('This role is not open.')
  const [rows, pool] = await Promise.all([loadRows(supabase, role.id), loadPool(supabase, role)])
  if (rows.some((r) => r.approved_at)) throw new Error('This role has already had its batch.')
  if (rows.some((r) => r.status === 'draft')) throw new Error('There is already a draft for this role.')

  const best = await nextBest(supabase, role, pool)
  if (best.length < MIN_MATCHES) {
    throw new Error(`Only ${best.length} matches, so there is nothing to send. At least ${MIN_MATCHES} are needed.`)
  }
  await addToDraft(supabase, role.id, best.slice(0, BATCH_SIZE), 0)
  return { success: true }
}

export async function removeFromDraft(supabase, roleId, candidateId) {
  const role = await loadRole(supabase, roleId)
  const removed = unwrap(
    await supabase
      .from('role_recommendations')
      .update({ status: 'removed' })
      .eq('role_id', role.id)
      .eq('candidate_id', candidateId)
      .eq('status', 'draft')
      .select('id'),
  )
  if (removed.length === 0) throw new Error('That candidate is not in the draft.')

  const [rows, pool] = await Promise.all([loadRows(supabase, role.id), loadPool(supabase, role)])
  const best = await nextBest(supabase, role, pool)
  const lastPosition = rows.reduce((max, r) => Math.max(max, r.position), 0)
  await addToDraft(supabase, role.id, best.slice(0, 1), lastPosition)
  return { success: true }
}

// `candidateIds` is the list the admin was looking at, so what's approved is
// what was seen.
export async function approveRecommendations(supabase, roleId, candidateIds) {
  const role = await loadRole(supabase, roleId)
  if (!role.is_active) throw new Error('This role is not open.')
  const [rows, pool] = await Promise.all([loadRows(supabase, role.id), loadPool(supabase, role)])
  const draft = rows.filter((r) => r.status === 'draft')
  if (draft.length === 0) throw new Error('There is no draft to approve.')

  const seen = new Set(candidateIds || [])
  if (seen.size !== draft.length || draft.some((r) => !seen.has(r.candidate_id))) {
    throw new Error('The draft has changed. Check the list and approve again.')
  }

  const gone = draft.filter((r) => !pool.openIds.has(r.candidate_id) || pool.shortlisted.has(r.candidate_id))
  if (gone.length > 0) {
    unwrap(await supabase.from('role_recommendations').delete().in('id', gone.map((r) => r.id)))
    const best = await nextBest(supabase, role, pool)
    const lastPosition = draft.reduce((max, r) => Math.max(max, r.position), 0)
    await addToDraft(supabase, role.id, best.slice(0, gone.length), lastPosition)
    throw new Error(`${gone.length} of these candidates can no longer be recommended and came off the list. Check it and approve again.`)
  }
  if (draft.length < MIN_MATCHES) throw new Error(`Fewer than ${MIN_MATCHES} candidates, so nothing was sent.`)

  const owner = await employerOwner(supabase, role.employer_id)

  // Claims the draft before sending, so a second click can't send it twice.
  const claimed = unwrap(
    await supabase
      .from('role_recommendations')
      .update({ status: 'waiting', approved_at: new Date().toISOString() })
      .in('id', draft.map((r) => r.id))
      .eq('status', 'draft')
      .select('id'),
  )
  if (claimed.length === 0) throw new Error('This draft has already been approved.')

  try {
    const { subject, html } = renderRecommendationEmail(role.id, role.title, claimed.length)
    // The account owner only, not the whole team.
    const result = await sendEmail({ type: 'recommendations', to: owner.email, subject, html })
    return { success: true, queued: Boolean(result.queued), recipient: owner.email }
  } catch (err) {
    // Neither sent nor saved for retry: back to a draft, so it can be approved again.
    await supabase
      .from('role_recommendations')
      .update({ status: 'draft', approved_at: null })
      .in('id', claimed.map((r) => r.id))
    throw err
  }
}

// The approved batch's email again, to the same person. The picks and what the
// employer has decided are left as they are.
export async function resendRecommendations(supabase, roleId) {
  const role = await loadRole(supabase, roleId)
  const rows = await loadRows(supabase, role.id)
  const sent = rows.filter((r) => r.approved_at && r.status !== 'removed')
  if (sent.length === 0) throw new Error('There is no approved batch to re-send.')

  const owner = await employerOwner(supabase, role.employer_id)
  const { subject, html } = renderRecommendationEmail(role.id, role.title, sent.length)
  const result = await sendEmail({ type: 'recommendations', to: owner.email, subject, html })
  return { success: true, queued: Boolean(result.queued), recipient: owner.email }
}

// ── Employer ─────────────────────────────────────────────────────────────────

async function cardFor(supabase, role, rows) {
  const pool = await loadPool(supabase, role, rows.map((r) => r.candidate_id))
  const waiting = waitingRows(rows, pool).map((r) => r.candidate_id)
  return waiting.length > 0 ? { roleId: role.id, roleTitle: role.title, waiting } : null
}

// One card per open role of this company with candidates still waiting for a
// decision. A company with none gets an empty list after one small query.
export async function employerCards(supabase, employerId) {
  const rows = await fetchAll(() =>
    supabase
      .from('role_recommendations')
      .select('role_id, candidate_id, status, position, roles!inner(employer_id, title, is_active)')
      .eq('roles.employer_id', employerId)
      .eq('status', 'waiting')
      .order('position')
      .order('id'),
  )
  const byRole = new Map()
  rows
    .filter((r) => r.roles.is_active)
    .forEach((r) => {
      if (!byRole.has(r.role_id)) byRole.set(r.role_id, [])
      byRole.get(r.role_id).push(r)
    })

  const cards = await Promise.all(
    [...byRole].map(([id, roleRows]) =>
      cardFor(supabase, { id, employer_id: employerId, title: roleRows[0].roles.title }, roleRows),
    ),
  )
  return cards.filter(Boolean).sort((a, b) => a.roleTitle.localeCompare(b.roleTitle))
}

async function ownedRole(supabase, employerId, roleId) {
  const role = await loadRole(supabase, roleId)
  if (role.employer_id !== employerId) throw new Error('That role does not belong to your company.')
  return role
}

export async function decideRecommendation(supabase, employerId, roleId, candidateId, decision) {
  if (decision !== 'shortlisted' && decision !== 'skipped') throw new Error('Unknown decision')
  const role = await ownedRole(supabase, employerId, roleId)
  unwrap(
    await supabase
      .from('role_recommendations')
      .update({ status: decision, decided_at: new Date().toISOString() })
      .eq('role_id', role.id)
      .eq('candidate_id', candidateId)
      .eq('status', 'waiting'),
  )
  return { success: true }
}
