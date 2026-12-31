// The "a company is waiting for Mellow picks" email to the admin, sent when a
// role is posted: once per company, and not at all once a batch has been
// drafted for any of its roles. Goes to ADMIN_NOTIFY_EMAIL.

import { unwrap } from './db.js'
import { sendEmail } from './resend.js'
import { renderEmailHtml, SITE_URL } from './email-template.js'
import { escapeHtml } from './html.js'

// The alert is for a role that has just been posted, not for one posted earlier.
const JUST_POSTED_MS = 10 * 60 * 1000

async function actsFor(supabase, userId, employerId) {
  const owned = unwrap(await supabase.from('employer_profiles').select('id').eq('id', employerId).eq('user_id', userId).maybeSingle())
  if (owned) return true
  const member = unwrap(
    await supabase
      .from('employer_team_members')
      .select('id')
      .eq('employer_id', employerId)
      .eq('user_id', userId)
      .eq('status', 'active')
      .maybeSingle(),
  )
  return Boolean(member)
}

// Never throws: posting a role and its "Your role is live" email don't depend
// on this.
export async function alertPicksWaiting(supabase, roleId, userId) {
  try {
    const to = process.env.ADMIN_NOTIFY_EMAIL
    if (!to) return

    const role = unwrap(
      await supabase.from('roles').select('employer_id, title, is_active, created_at').eq('id', roleId).maybeSingle(),
    )
    if (!role?.is_active || Date.now() - Date.parse(role.created_at) > JUST_POSTED_MS) return
    if (!(await actsFor(supabase, userId, role.employer_id))) return

    const drafted = unwrap(
      await supabase
        .from('role_recommendations')
        .select('id, roles!inner(employer_id)')
        .eq('roles.employer_id', role.employer_id)
        .limit(1),
    )
    if (drafted.length > 0) return

    const employer = unwrap(
      await supabase.from('employer_profiles').select('company_name').eq('id', role.employer_id).single(),
    )
    const company = employer.company_name || 'A company'

    // Claims the company before sending, so it can't be alerted twice.
    const { error: claimError } = await supabase.from('picks_alerts').insert({ employer_id: role.employer_id })
    if (claimError) {
      if (claimError.code === '23505') return
      throw new Error(claimError.message)
    }

    try {
      await sendEmail({
        type: 'picks-alert',
        to,
        subject: `${company} is waiting for Mellow picks`,
        html: renderEmailHtml({
          heading: 'Waiting for Mellow picks',
          bodyText: `${escapeHtml(company)} posted a ${escapeHtml(role.title)} role and hasn’t had Mellow picks yet.`,
          ctaLabel: 'Open Mellow picks',
          ctaUrl: `${SITE_URL}/admin?tab=mellow-picks`,
        }),
      })
    } catch (err) {
      // Neither sent nor saved for retry: their next role can alert again.
      await supabase.from('picks_alerts').delete().eq('employer_id', role.employer_id)
      throw err
    }
  } catch (err) {
    console.error('Mellow picks alert not sent:', err.message)
  }
}
