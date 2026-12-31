// Who may ask api/email.js for each email, what state the record has to be in,
// and how often it can go out. That endpoint works with the service role key,
// so these checks are what stops a signed-in user naming someone else's record.

import { createHash } from 'node:crypto'
import { unwrap, getEmployerUserIds } from './db.js'

// The app asks for most emails straight after writing the record. Times are the
// database's own, so the sender's clock doesn't come into it.
const JUST_NOW_MS = 10 * 60 * 1000
// Re-inviting the same address, and invitations per company.
const INVITE_WAIT_MS = 60 * 60 * 1000
const INVITES_PER_DAY = 10
const DAY_MS = 24 * 60 * 60 * 1000

const justNow = (time) => Boolean(time) && Math.abs(Date.now() - Date.parse(time)) <= JUST_NOW_MS
const refuse = (reason) => ({ refused: reason })

async function row(supabase, table, columns, id) {
  return unwrap(await supabase.from(table).select(columns).eq('id', id).maybeSingle())
}

async function actsFor(supabase, userId, employerId) {
  return (await getEmployerUserIds(supabase, employerId)).includes(userId)
}

async function isCandidate(supabase, userId, candidateId) {
  const candidate = await row(supabase, 'candidate_profiles', 'user_id', candidateId)
  return candidate?.user_id === userId
}

// The application, if the user acts for the company whose role it is.
async function applicationToTheirRole(supabase, userId, applicationId) {
  const application = await row(supabase, 'applications', 'role_id, status', applicationId)
  if (!application) return null
  const role = await row(supabase, 'roles', 'employer_id', application.role_id)
  return role && (await actsFor(supabase, userId, role.employer_id)) ? application : null
}

// One rule per action. Each returns `{ refused }`, or the `claim` that stops
// the same email going out twice, or nothing for the emails that already
// record that they've been sent.
const RULES = {
  async 'candidate-welcome'(supabase, { candidateId }, userId) {
    return (await isCandidate(supabase, userId, candidateId)) ? {} : refuse('not their profile')
  },

  async 'employer-welcome'(supabase, body, userId) {
    return body.userId === userId ? {} : refuse('not their account')
  },

  async 'role-live-notification'(supabase, { roleId }, userId) {
    const role = await row(supabase, 'roles', 'employer_id, is_active, created_at', roleId)
    if (!role || !(await actsFor(supabase, userId, role.employer_id))) return refuse("not their company's role")
    if (!role.is_active || !justNow(role.created_at)) return refuse('role was not just posted')
    return { claim: { key: roleId } }
  },

  async 'message-notification'(supabase, { messageId }, userId) {
    const message = await row(supabase, 'messages', 'sender_id, sent_at', messageId)
    if (message?.sender_id !== userId) return refuse('not their message')
    if (!justNow(message.sent_at)) return refuse('message was not just sent')
    return { claim: { key: messageId } }
  },

  async 'application-notification'(supabase, { applicationId }, userId) {
    const application = await row(supabase, 'applications', 'candidate_id, role_id, applied_at', applicationId)
    if (!application || !(await isCandidate(supabase, userId, application.candidate_id))) return refuse('not their application')
    if (!justNow(application.applied_at)) return refuse('application was not just made')
    // Once per person and role, even if they withdraw and apply again.
    return { claim: { key: `${application.candidate_id}:${application.role_id}` } }
  },

  async 'shortlist-notification'(supabase, { shortlistId }, userId) {
    const shortlist = await row(supabase, 'shortlists', 'employer_id, candidate_id, role_id, created_at', shortlistId)
    if (!shortlist || !(await actsFor(supabase, userId, shortlist.employer_id))) return refuse("not their company's shortlist")
    if (!justNow(shortlist.created_at)) return refuse('shortlist was not just made')
    // Once per company, person and role, even if removed and added again.
    return { claim: { key: `${shortlist.employer_id}:${shortlist.candidate_id}:${shortlist.role_id || ''}` } }
  },

  async 'rejection-notification'(supabase, { applicationId }, userId) {
    const application = await applicationToTheirRole(supabase, userId, applicationId)
    if (!application) return refuse("not an application to their company's role")
    if (application.status !== 'rejected') return refuse('application is not rejected')
    return { claim: { key: applicationId } }
  },

  async 'custom-stage-notification'(supabase, { applicationId }, userId) {
    const application = await applicationToTheirRole(supabase, userId, applicationId)
    return application ? {} : refuse("not an application to their company's role")
  },

  async 'question-asked'(supabase, { questionId }, userId) {
    const question = await row(supabase, 'video_questions', 'employer_id, status, asked_at', questionId)
    if (!question || !(await actsFor(supabase, userId, question.employer_id))) return refuse("not their company's question")
    if (question.status !== 'pending' || !justNow(question.asked_at)) return refuse('question was not just asked')
    return { claim: { key: questionId } }
  },

  // Owners only, as on the Team page. No "just now" check: a re-invite's date
  // is set by the owner's own computer.
  async 'team-invite'(supabase, { teamMemberId }, userId) {
    const member = await row(supabase, 'employer_team_members', 'employer_id, status, invited_email, invite_token', teamMemberId)
    const employer = member && (await row(supabase, 'employer_profiles', 'user_id', member.employer_id))
    if (employer?.user_id !== userId) return refuse("not their company's invitation")
    if (member.status !== 'invited') return refuse('invitation is not waiting to be accepted')
    // Keyed by the address (hashed) and this invitation's token, so a fresh
    // invitation to a removed teammate is emailed again.
    const address = createHash('sha256').update(member.invited_email.trim().toLowerCase()).digest('hex').slice(0, 32)
    return { claim: { key: `${address}|${member.invite_token}`, scope: member.employer_id, address } }
  },

  async 'role-status-changed'(supabase, { roleId }, userId) {
    const role = await row(supabase, 'roles', 'employer_id, status_changed_by, status_changed_at', roleId)
    if (!role || !(await actsFor(supabase, userId, role.employer_id))) return refuse("not their company's role")
    if (role.status_changed_by !== userId || !justNow(role.status_changed_at)) return refuse('they did not just change it')
    return { claim: { key: `${roleId}:${role.status_changed_at}` } }
  },
}

export async function checkEmailRequest(supabase, action, body, userId) {
  return Object.hasOwn(RULES, action) ? RULES[action](supabase, body, userId) : {}
}

// Records the send before it happens, in email_sends (migration 0104). Returns
// null if this email has had its turn, otherwise a function that takes the
// record back after a failed send. If the record can't be written (say the
// migration hasn't run) the email still goes: the checks above have passed.
export async function claimSend(supabase, action, { key, scope = null, address }) {
  const { error } = await supabase.from('email_sends').insert({ action, record_key: key, scope })
  if (error?.code === '23505') return null
  if (error) {
    console.error(`[email] ${action} not recorded:`, error.message)
    return async () => {}
  }
  const release = () => supabase.from('email_sends').delete().eq('action', action).eq('record_key', key)

  if (address) {
    // Counted after claiming, so requests made at once can't all slip through.
    const recent = unwrap(
      await supabase
        .from('email_sends')
        .select('record_key, sent_at')
        .eq('action', action)
        .eq('scope', scope)
        .gte('sent_at', new Date(Date.now() - DAY_MS).toISOString()),
    ).filter((r) => r.record_key !== key)
    const tooSoon = recent.some(
      (r) => r.record_key.startsWith(`${address}|`) && Date.now() - Date.parse(r.sent_at) < INVITE_WAIT_MS,
    )
    if (tooSoon || recent.length >= INVITES_PER_DAY) {
      await release()
      return null
    }
  }
  return release
}
