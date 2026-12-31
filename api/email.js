// Vercel serverless function. Sends transactional emails via Resend.
// Runs server-side only — RESEND_API_KEY and the Supabase service role key
// never reach the browser. Callers pass only IDs; this function looks up the
// authoritative data itself via the service role client rather than trusting
// client-supplied email content.
//
// Requires a valid Supabase session bearer token, and then checks that this
// user is entitled to ask for this email about this record, and that it hasn't
// already gone out (see _lib/email-guard.js).

import { createClient } from '@supabase/supabase-js'
import { sendEmail } from './_lib/resend.js'
import { renderEmailHtml, SITE_URL } from './_lib/email-template.js'
import { getServiceClient, unwrap, getCandidateContact, getEmployerContact, getEmployerEmails, getEmployerUserIds } from './_lib/db.js'
import { escapeHtml } from './_lib/html.js'
import { sendLiveWelcomeEmail, renderEmployerWelcomeEmail } from './_lib/welcomeEmail.js'
import { firstNameOf } from './_lib/profileLinkEmails.js'
import { alertPicksWaiting } from './_lib/picks-alert.js'
import { checkEmailRequest, claimSend } from './_lib/email-guard.js'
// Pure functions only (no supabase import, no env var reads) — safe to
// import here unlike src/lib/employerAccess.js (see getCandidateContact's
// own comment in db.js for why that one specifically can't be).
import { reviewingStageId, shortlistedStageId } from '../src/lib/pipelineStages.js'
import { ANSWER_WINDOW_DAYS } from '../src/lib/videoQuestions.js'

function getAnonClient() {
  return createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
}

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body)
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

// Fires the candidate "Welcome to Mellow" email exactly once, and only for a
// candidate whose profile is live. Three triggers send it, all through
// _lib/welcomeEmail.js's sendLiveWelcomeEmail and all re-verifying eligibility
// rather than trusting the caller: Dashboard.jsx's candidate-welcome notify(),
// fired the first time a live candidate lands on their dashboard, and the
// hourly api/cron/live-profile-emails.js and daily api/cron/welcome-email-nudge.js,
// which cover live candidates who never open the dashboard. welcome_email_sent
// keeps the three from ever double-sending. Candidates who haven't finished
// onboarding get no welcome email; their nudge is onboarding-dropoff-nudge.js.
async function sendCandidateWelcome(supabase, candidateId) {
  const candidate = unwrap(
    await supabase
      .from('candidate_profiles')
      .select('id, user_id, full_name, is_live, welcome_email_sent')
      .eq('id', candidateId)
      .single(),
  )
  if (candidate.welcome_email_sent || !candidate.is_live) return { skipped: true }

  // Claims the send atomically before actually sending, rather than just
  // checking here and writing welcome_email_sent at the end — two
  // concurrent triggers (two open dashboard tabs, or this and a 30s poll
  // landing right before the other's write completes) would otherwise both
  // read false above and both send. The extra .eq('welcome_email_sent',
  // false) makes this a conditional update: only the request whose write
  // actually matches a row (still false at that instant) wins the race.
  const { data: claimed } = await supabase
    .from('candidate_profiles')
    .update({ welcome_email_sent: true })
    .eq('id', candidate.id)
    .eq('welcome_email_sent', false)
    .select('id')
    .maybeSingle()
  if (!claimed) return { skipped: true }

  // The claim above is released again if anything below fails, so the flag
  // never says "welcomed" for someone who never got the email — the hourly
  // and daily crons then pick them up on a later run. Same pattern as
  // live-profile-emails.js and welcome-email-nudge.js.
  try {
    const user = unwrap(await supabase.from('users').select('email').eq('id', candidate.user_id).single())

    // This function only ever fires once is_live is already true (the check
    // above); candidates who haven't finished onboarding never get this
    // email. Telling an already-live candidate to "complete your profile,
    // upload your video" would describe the one thing they just did.
    await sendLiveWelcomeEmail(user.email, candidate.full_name)
  } catch (err) {
    await supabase.from('candidate_profiles').update({ welcome_email_sent: false }).eq('id', candidate.id)
    throw err
  }

  return { sent: true }
}

async function sendEmployerWelcome(supabase, userId) {
  const employer = unwrap(
    await supabase.from('employer_profiles').select('id, welcome_email_sent, company_name').eq('user_id', userId).single(),
  )
  if (employer.welcome_email_sent) return { skipped: true }

  // Same atomic-claim pattern as sendCandidateWelcome above — two tabs
  // finishing onboarding for the same employer near-simultaneously would
  // otherwise both read welcome_email_sent as false and both send.
  const { data: claimed } = await supabase
    .from('employer_profiles')
    .update({ welcome_email_sent: true })
    .eq('id', employer.id)
    .eq('welcome_email_sent', false)
    .select('id')
    .maybeSingle()
  if (!claimed) return { skipped: true }

  // The claim above is released again if anything below fails, so the flag
  // never says "welcomed" for an employer who never got the email — the next
  // trigger retries. Same pattern as sendCandidateWelcome.
  try {
    const user = unwrap(await supabase.from('users').select('email').eq('id', userId).single())

    const { subject, html } = renderEmployerWelcomeEmail({ companyName: employer.company_name })
    return await sendEmail({ type: 'employer-welcome', to: user.email, subject, html })
  } catch (err) {
    await supabase.from('employer_profiles').update({ welcome_email_sent: false }).eq('id', employer.id)
    throw err
  }
}

// Fires once per role posted, in one of two variants. The fuller "make it
// stand out" pitch (with the second "Add your company video" CTA) only
// goes out for a genuinely first-ever active role from an employer who
// still has no company video — every other case (a second-or-later role,
// or a video already on file) gets the plain, role-specific notice
// instead. "First role" is re-checked here by counting the employer's
// OTHER active roles (excluding this one) rather than trusted from the
// caller — zero means this is their first.
async function sendRoleLiveNotification(supabase, roleId) {
  const role = unwrap(
    await supabase.from('roles').select('title, slug, employer_id').eq('id', roleId).single(),
  )
  const employer = unwrap(
    await supabase.from('employer_profiles').select('intro_video_url').eq('id', role.employer_id).single(),
  )
  const emails = await getEmployerEmails(supabase, role.employer_id)
  if (emails.length === 0) return { skipped: true }

  const priorActiveRoles = unwrap(
    await supabase
      .from('roles')
      .select('id')
      .eq('employer_id', role.employer_id)
      .eq('is_active', true)
      .neq('id', roleId),
  )
  const isFirstRole = priorActiveRoles.length === 0
  const hasVideo = Boolean(employer.intro_video_url)

  if (isFirstRole && !hasVideo) {
    return sendEmail({
      type: 'role-live-notification',
      to: emails,
      subject: `Your ${role.title} role is live`,
      html: renderEmailHtml({
        heading: 'Start finding talent',
        bodyText:
          'Employers who add a company video get more applications. Talent wants to know who they will be working with before they apply, a 60-second video gives them exactly that. It takes two minutes to record and makes your role stand out from every other posting.',
        ctaLabel: 'View your role',
        ctaUrl: `${SITE_URL}/jobs/${role.slug}`,
        secondaryCtaLabel: 'Add your company video',
        secondaryCtaUrl: `${SITE_URL}/employer/profile/edit#intro-video-section`,
        signOff: true,
        illustration: 'Collaborate2.png',
      }),
    })
  }

  return sendEmail({
    type: 'role-live-notification',
    to: emails,
    subject: `Your ${role.title} role is live`,
    html: renderEmailHtml({
      heading: 'Start finding talent',
      bodyText: `Your ${escapeHtml(role.title)} role has been posted successfully. Talent can now discover and apply to it on Mellow. Share it widely to get the best applications.`,
      ctaLabel: 'View your role',
      ctaUrl: `${SITE_URL}/jobs/${role.slug}`,
      signOff: true,
      illustration: 'Collaborate2.png',
    }),
  })
}

// The company a user acts for, as its owner or an active teammate; null if
// neither.
async function getCompanyNameForUser(supabase, userId) {
  const owned = unwrap(
    await supabase.from('employer_profiles').select('company_name').eq('user_id', userId).maybeSingle(),
  )
  if (owned?.company_name) return owned.company_name.trim()

  const membership = unwrap(
    await supabase
      .from('employer_team_members')
      .select('employer_profiles(company_name)')
      .eq('user_id', userId)
      .eq('status', 'active')
      .limit(1)
      .maybeSingle(),
  )
  return membership?.employer_profiles?.company_name?.trim() || null
}

// The name the recipient knows the sender by, matching the in-app inbox: a
// candidate's full name, or the company name for anyone sending on a
// company's behalf.
async function getMessageSenderName(supabase, senderId, recipientType) {
  if (recipientType === 'employer') {
    const candidate = unwrap(
      await supabase.from('candidate_profiles').select('full_name').eq('user_id', senderId).maybeSingle(),
    )
    return candidate?.full_name?.trim() || 'Someone'
  }

  return (await getCompanyNameForUser(supabase, senderId)) || 'Someone'
}

async function sendMessageNotification(supabase, messageId) {
  const message = unwrap(
    await supabase.from('messages').select('sender_id, recipient_id').eq('id', messageId).single(),
  )
  const recipient = unwrap(
    await supabase.from('users').select('email, user_type').eq('id', message.recipient_id).single(),
  )

  const senderName = await getMessageSenderName(supabase, message.sender_id, recipient.user_type)

  // Candidates are greeted by first name; employers (owners and teammates)
  // by company name, like the other employer emails.
  let greetingName
  if (recipient.user_type === 'employer') {
    greetingName = (await getCompanyNameForUser(supabase, message.recipient_id)) || 'there'
  } else {
    const profile = unwrap(
      await supabase.from('candidate_profiles').select('full_name').eq('user_id', message.recipient_id).maybeSingle(),
    )
    greetingName = firstNameOf(profile?.full_name)
  }

  return sendEmail({
    type: 'message-notification',
    to: recipient.email,
    subject: 'You have a new message',
    html: renderEmailHtml({
      heading: `${escapeHtml(senderName)} sent you a message`,
      bodyText: `Hey ${escapeHtml(greetingName)},<br /><br />Don’t keep them waiting.`,
      ctaLabel: 'Reply now',
      ctaUrl: `${SITE_URL}${recipient.user_type === 'employer' ? '/employer/messages' : '/messages'}`,
      signOff: true,
      illustration: 'connection.png',
    }),
  })
}

// Fires exactly once per employer, the moment they receive their very
// first application across every role they've ever posted — introducing
// Ask a Video Question right when they're excited about a new applicant
// and thinking about next steps. "First ever" is re-derived by counting
// every other application against any of this employer's roles (not just
// this one), same "count what came before, excluding this row" convention
// as sendRoleLiveNotification's isFirstRole check above — zero means this
// application IS the first. Claimed atomically before sending (same
// pattern as sendEmployerWelcome/sendCandidateWelcome) so two applications
// landing near-simultaneously can't both think they're the first. Goes to
// the account owner only, never the whole team, per spec.
async function maybeSendFirstApplicationEmail(supabase, employerId, roleId, applicationId) {
  const employer = unwrap(
    await supabase.from('employer_profiles').select('first_application_email_sent').eq('id', employerId).single(),
  )
  if (employer.first_application_email_sent) return

  const { count: priorApplications, error: countError } = await supabase
    .from('applications')
    .select('id, roles!inner(employer_id)', { count: 'exact', head: true })
    .eq('roles.employer_id', employerId)
    .neq('id', applicationId)
  if (countError) throw new Error(countError.message)
  if (priorApplications > 0) return

  const { data: claimed } = await supabase
    .from('employer_profiles')
    .update({ first_application_email_sent: true })
    .eq('id', employerId)
    .eq('first_application_email_sent', false)
    .select('id')
    .maybeSingle()
  if (!claimed) return

  const { email } = await getEmployerContact(supabase, employerId)

  await sendEmail({
    type: 'first-application',
    to: email,
    subject: 'You just got your first applicant. Here is how to get more from them',
    html: renderEmailHtml({
      heading: 'Your first applicant is here',
      bodyText:
        'Congratulations on your first application on Mellow. Want to know more about this candidate before reaching out? Try Ask a Question. Go to your applicants page, open the candidate and click Ask a Question. They record their answer and you watch it when you are ready. No scheduling, no back and forth. Just better information before the first interview.',
      ctaLabel: 'View your applicant',
      ctaUrl: `${SITE_URL}/employer/roles/${roleId}/applicants`,
      illustration: 'Collaborate2.png',
    }),
  })
}

async function sendApplicationNotification(supabase, applicationId) {
  const application = unwrap(
    await supabase.from('applications').select('candidate_id, role_id').eq('id', applicationId).single(),
  )
  const candidate = unwrap(
    await supabase.from('candidate_profiles').select('full_name, username').eq('id', application.candidate_id).single(),
  )
  const role = unwrap(
    await supabase
      .from('roles')
      .select('title, employer_id')
      .eq('id', application.role_id)
      .single(),
  )
  const emails = await getEmployerEmails(supabase, role.employer_id)
  if (emails.length === 0) return { skipped: true }

  const result = await sendEmail({
    type: 'application-notification',
    to: emails,
    subject: `New application for ${role.title}`,
    html: renderEmailHtml({
      heading: `${escapeHtml(firstNameOf(candidate.full_name))} is ready to meet you`,
      bodyText: `A new application just came in for ${escapeHtml(role.title)}. Watch their video profile and see if they’re the right fit.`,
      ctaLabel: 'View profile',
      ctaUrl: `${SITE_URL}/profile/${candidate.username || application.candidate_id}`,
      secondaryCtaLabel: 'View hiring pipeline',
      secondaryCtaUrl: `${SITE_URL}/employer/roles/${application.role_id}/applicants`,
      signOff: true,
      illustration: 'Flexible.PNG',
    }),
  })

  await maybeSendFirstApplicationEmail(supabase, role.employer_id, application.role_id, applicationId)

  return result
}

async function sendShortlistNotification(supabase, shortlistId) {
  const shortlist = unwrap(
    await supabase.from('shortlists').select('candidate_id').eq('id', shortlistId).single(),
  )
  const candidate = unwrap(
    await supabase
      .from('candidate_profiles')
      .select('user_id, full_name')
      .eq('id', shortlist.candidate_id)
      .single(),
  )
  const candidateUser = unwrap(await supabase.from('users').select('email').eq('id', candidate.user_id).single())

  return sendEmail({
    type: 'shortlist-notification',
    to: candidateUser.email,
    subject: "You've been shortlisted",
    html: renderEmailHtml({
      heading: 'An employer noticed you',
      bodyText: `Hey ${escapeHtml(firstNameOf(candidate.full_name))},<br /><br />Your Mellow profile caught someone’s attention. Keep it up to date — they may reach out soon.<br /><br />If you haven’t already, add your meeting link to your profile so employers can book a time with you directly. Calendly, Zoom, Google Meet, or any scheduling tool works.`,
      ctaLabel: 'Add your meeting link',
      ctaUrl: `${SITE_URL}/profile/edit#links-section`,
      signOff: true,
      illustration: 'Your_Requested_Is_Posted_v3.png',
    }),
  })
}

// Roles whose rejection email names a different job and company from the
// listing, keyed by roles.slug (set once when the role is posted, so editing
// the title doesn't change it). The mellow-cto listing is really a Software
// Engineer role at Farmsent.
const REJECTION_EMAIL_OVERRIDES = {
  'mellow-cto': { roleTitle: 'Software Engineer', companyName: 'Farmsent' },
}

async function sendRejectionNotification(supabase, applicationId) {
  const application = unwrap(
    await supabase.from('applications').select('candidate_id, role_id').eq('id', applicationId).single(),
  )
  const role = unwrap(
    await supabase
      .from('roles')
      .select('title, slug, employer_profiles(company_name)')
      .eq('id', application.role_id)
      .single(),
  )
  const { email, fullName } = await getCandidateContact(supabase, application.candidate_id)
  const override = REJECTION_EMAIL_OVERRIDES[role.slug]
  const roleTitle = override?.roleTitle || role.title
  const companyName = override?.companyName || role.employer_profiles?.company_name || 'the company'

  return sendEmail({
    type: 'rejection-notification',
    to: email,
    subject: `Update on your application to ${companyName}`,
    html: renderEmailHtml({
      heading: 'Thank you for applying',
      bodyText: `Hey ${escapeHtml(firstNameOf(fullName))},<br /><br />We really appreciate you taking the time to apply for ${escapeHtml(roleTitle)} at ${escapeHtml(companyName)} and for putting yourself out there. After careful consideration we have decided not to move forward with your application. We wish you all the best and hope the right opportunity finds you soon.`,
      illustration: 'plant.PNG',
    }),
  })
}

// Fires when an employer moves a candidate into a genuine custom pipeline
// stage (Interview, Technical test, Final offer, etc.) — never for New,
// Reviewing, Shortlisted, or Rejected, which have their own notifications
// (or none) elsewhere. Deliberately vague about which stage: the point is
// "you're progressing," not exposing the employer's internal pipeline
// naming to the candidate.
//
// custom_stage_id is checked against the role's own builtin Reviewing/
// Shortlisted ids (see src/lib/pipelineStages.js) rather than trusted from
// the caller, since RoleApplicants.jsx already generalizes all three kinds
// of stage through the same custom_stage_id column.
//
// Dedup ("once per candidate per role, ever — not once per stage") claims
// applications.custom_stage_notified_at (migration 0078) atomically before
// sending, the same conditional-update pattern as the welcome emails above
// — not a read-then-count over candidate_activity_log, which two team
// members moving the same candidate into a custom stage at nearly the same
// instant could both read before either write committed. applications
// already has a unique (candidate_id, role_id) constraint (migration 0001),
// so applicationId itself is exactly the right thing to claim on. A
// candidate who was already notified once for this role stays suppressed
// even after being moved to a different custom stage later, since the
// column is never cleared.
async function sendCustomStageNotification(supabase, applicationId) {
  const application = unwrap(
    await supabase
      .from('applications')
      .select('candidate_id, role_id, custom_stage_id, custom_stage_notified_at')
      .eq('id', applicationId)
      .single(),
  )
  if (
    !application.custom_stage_id ||
    application.custom_stage_id === reviewingStageId(application.role_id) ||
    application.custom_stage_id === shortlistedStageId(application.role_id)
  ) {
    console.log(`[custom-stage-notification] skipped application ${applicationId}: not a genuine custom stage`)
    return { skipped: true }
  }
  if (application.custom_stage_notified_at) {
    console.log(
      `[custom-stage-notification] skipped application ${applicationId}: already notified once for role ${application.role_id}`,
    )
    return { skipped: true }
  }

  const stage = unwrap(
    await supabase.from('role_pipeline_stages').select('name').eq('id', application.custom_stage_id).single(),
  )

  const { data: claimed } = await supabase
    .from('applications')
    .update({ custom_stage_notified_at: new Date().toISOString() })
    .eq('id', applicationId)
    .is('custom_stage_notified_at', null)
    .select('id')
    .maybeSingle()
  if (!claimed) {
    console.log(`[custom-stage-notification] skipped application ${applicationId}: lost the claim race`)
    return { skipped: true }
  }

  const role = unwrap(
    await supabase.from('roles').select('title, employer_profiles(company_name)').eq('id', application.role_id).single(),
  )
  const candidate = unwrap(
    await supabase.from('candidate_profiles').select('calendly_url').eq('id', application.candidate_id).single(),
  )
  const { email } = await getCandidateContact(supabase, application.candidate_id)
  const companyName = role.employer_profiles?.company_name || 'the company'

  // Same meeting-link nudge as sendShortlistNotification, and same reason —
  // only shown when the candidate doesn't already have one set.
  const calendlyNudge = candidate.calendly_url
    ? ''
    : '<br><br>Make it easy for employers to reach you. Add your meeting link to your profile so they can book a meeting with you directly. Calendly, Zoom, Google Meet, or any scheduling tool works.<br><br>' +
      `<a href="${SITE_URL}/profile/edit#links-section" style="color:#005ef5;font-weight:700;text-decoration:none;">Add your meeting link</a>`

  const emailHtml = renderEmailHtml({
    heading: 'Good news',
    bodyText: `Your application at ${escapeHtml(companyName)} for ${escapeHtml(role.title)} is progressing. The team is reviewing your profile and will be in touch soon. Keep an eye on your messages.${calendlyNudge}`,
    ctaLabel: 'View my applications',
    ctaUrl: `${SITE_URL}/applications`,
    illustration: 'Client_to_creative.png',
  })

  // Logged in full (not just a one-line summary) specifically so this is
  // checkable straight from Vercel's function logs in production, where
  // there's no other way to see what actually got generated for a given
  // send. ctaUrl above is a template literal built from SITE_URL
  // ('https://beta.joinmellow.xyz') + '/applications' — there is no other
  // ctaUrl in this function and no path that falls through to '/dashboard'.
  console.log(
    `[custom-stage-notification] sending to application ${applicationId} for stage "${stage.name}", to=${email}\n${emailHtml}`,
  )

  return sendEmail({
    type: 'custom-stage-notification',
    to: email,
    subject: `Your application at ${companyName} is moving forward`,
    html: emailHtml,
  })
}

async function sendTeamInvite(supabase, teamMemberId) {
  const teamMember = unwrap(
    await supabase
      .from('employer_team_members')
      .select('invited_email, invite_token, invited_by, employer_profiles(company_name)')
      .eq('id', teamMemberId)
      .single(),
  )
  const inviter = unwrap(await supabase.from('users').select('email').eq('id', teamMember.invited_by).single())
  const companyName = teamMember.employer_profiles?.company_name || 'their company'

  return sendEmail({
    type: 'team-invite',
    to: teamMember.invited_email,
    subject: `You've been invited to join ${companyName} on Mellow`,
    html: renderEmailHtml({
      heading: `Join ${escapeHtml(companyName)} on Mellow`,
      bodyText: `${escapeHtml(inviter.email)} has invited you to join ${escapeHtml(companyName)}'s team on Mellow. Accept the invitation to help manage applications, message candidates, and post roles.`,
      ctaLabel: 'Accept invitation',
      ctaUrl: `${SITE_URL}/employer/team/accept?token=${teamMember.invite_token}`,
      illustration: 'Collaborate2.png',
    }),
  })
}

// Fires right after a client-side pause/close successfully lands (see
// employer/Roles.jsx's changeStatus) — status_changed_by/_email were
// already stamped by the same database trigger that sets
// status_changed_at (migration 0075), so this doesn't need the caller to
// tell it (or trust it about) who actually made the change. Every other
// active team member gets one, the person who made the change does not
// — they already know.
async function sendRoleStatusChangeNotification(supabase, roleId) {
  const role = unwrap(
    await supabase
      .from('roles')
      .select('title, status, employer_id, status_changed_by, status_changed_by_email')
      .eq('id', roleId)
      .single(),
  )
  // Already reopened (or edited again) by the time this ran — nothing
  // left to tell anyone about.
  if (role.status !== 'paused' && role.status !== 'closed') return { skipped: true }

  const teamUserIds = await getEmployerUserIds(supabase, role.employer_id)
  const recipientUserIds = teamUserIds.filter((id) => id !== role.status_changed_by)
  if (recipientUserIds.length === 0) return { skipped: true }

  const { data: recipients } = await supabase.from('users').select('email').in('id', recipientUserIds)
  const emails = (recipients || []).map((u) => u.email).filter(Boolean)
  if (emails.length === 0) return { skipped: true }

  const actorLabel = role.status_changed_by_email || 'A team member'
  const verb = role.status === 'paused' ? 'paused' : 'closed'

  return sendEmail({
    type: 'role-status-changed',
    to: emails,
    subject: `${role.title} was ${verb}`,
    html: renderEmailHtml({
      heading: `A role was ${verb}`,
      bodyText: `${escapeHtml(actorLabel)} ${verb} the role ${escapeHtml(role.title)}.`,
      ctaLabel: 'View role',
      ctaUrl: `${SITE_URL}/employer/roles`,
      illustration: 'Collaborate2.png',
    }),
  })
}

async function sendQuestionAskedNotification(supabase, questionId) {
  const question = unwrap(
    await supabase.from('video_questions').select('answer_token, role_id, employer_id, candidate_id').eq('id', questionId).single(),
  )
  const role = unwrap(await supabase.from('roles').select('title').eq('id', question.role_id).single())
  const employer = unwrap(
    await supabase.from('employer_profiles').select('company_name').eq('id', question.employer_id).single(),
  )
  const { email } = await getCandidateContact(supabase, question.candidate_id)
  const companyName = employer.company_name || 'A company'

  return sendEmail({
    type: 'question-asked',
    to: email,
    subject: `${companyName} has a question for you`,
    html: renderEmailHtml({
      heading: 'You have been asked a question',
      bodyText: `${escapeHtml(companyName)} would like to know more about you. They have sent you a question as part of your application for ${escapeHtml(role.title)}. You have ${ANSWER_WINDOW_DAYS} days to record your answer.`,
      ctaLabel: 'Answer the question',
      ctaUrl: `${SITE_URL}/answer-question/${question.answer_token}`,
      illustration: 'Client_to_creative.png',
    }),
  })
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')

  if (req.method !== 'POST') {
    res.statusCode = 405
    res.end(JSON.stringify({ error: 'Method not allowed' }))
    return
  }

  let body
  try {
    body = await readJsonBody(req)
  } catch {
    res.statusCode = 400
    res.end(JSON.stringify({ error: 'Invalid JSON body' }))
    return
  }

  const authToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!authToken) {
    res.statusCode = 401
    res.end(JSON.stringify({ error: 'Missing authorization token' }))
    return
  }
  const { data: userData, error: userError } = await getAnonClient().auth.getUser(authToken)
  if (userError || !userData?.user) {
    res.statusCode = 401
    res.end(JSON.stringify({ error: 'Invalid or expired session' }))
    return
  }

  const { action } = body
  const supabase = getServiceClient()

  let release = null
  try {
    const { refused, claim } = await checkEmailRequest(supabase, action, body, userData.user.id)
    if (refused) {
      console.warn(`[email] refused ${action}: ${refused} (user ${userData.user.id})`)
      res.statusCode = 403
      res.end(JSON.stringify({ error: 'Not allowed' }))
      return
    }
    if (claim) {
      release = await claimSend(supabase, action, claim)
      if (!release) {
        console.log(`[email] skipped ${action}: already sent`)
        res.statusCode = 200
        res.end(JSON.stringify({ success: true, skipped: true }))
        return
      }
    }

    try {
      switch (action) {
        case 'candidate-welcome':
          await sendCandidateWelcome(supabase, body.candidateId)
          break
        case 'employer-welcome':
          await sendEmployerWelcome(supabase, body.userId)
          break
        case 'role-live-notification':
          try {
            await sendRoleLiveNotification(supabase, body.roleId)
          } finally {
            await alertPicksWaiting(supabase, body.roleId, userData.user.id)
          }
          break
        case 'message-notification':
          await sendMessageNotification(supabase, body.messageId)
          break
        case 'application-notification':
          await sendApplicationNotification(supabase, body.applicationId)
          break
        case 'shortlist-notification':
          await sendShortlistNotification(supabase, body.shortlistId)
          break
        case 'team-invite':
          await sendTeamInvite(supabase, body.teamMemberId)
          break
        case 'rejection-notification':
          await sendRejectionNotification(supabase, body.applicationId)
          break
        case 'custom-stage-notification':
          await sendCustomStageNotification(supabase, body.applicationId)
          break
        case 'question-asked':
          await sendQuestionAskedNotification(supabase, body.questionId)
          break
        case 'role-status-changed':
          await sendRoleStatusChangeNotification(supabase, body.roleId)
          break
        default:
          res.statusCode = 400
          res.end(JSON.stringify({ error: `Unknown action: ${action}` }))
          return
      }
    } catch (err) {
      // Nothing went out, so it can be asked for again.
      if (release) await release()
      throw err
    }
    res.statusCode = 200
    res.end(JSON.stringify({ success: true }))
  } catch (err) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: err.message }))
  }
}
