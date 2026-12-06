// Vercel Cron target — see the "crons" entry in vercel.json (runs daily).
// Three-email reminder sequence for candidates who saved their profile at
// the video step without uploading one (src/pages/candidate/ProfileEdit.jsx's
// "Save my profile and come back later" link) and still haven't gone live.
// Same runtime shape as the other cron handlers (GET-only, no request body)
// since Vercel Cron issues a plain GET request.

import { sendEmail } from '../_lib/resend.js'
import { renderEmailHtml, SITE_URL } from '../_lib/email-template.js'
import { getServiceClient, unwrap, getCandidateContact } from '../_lib/db.js'
import { isCronEmailPaused } from '../_lib/cronEmailPause.js'
import { escapeHtml } from '../_lib/html.js'
import { firstNameOf } from '../_lib/profileLinkEmails.js'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

// Indexed by the candidate's current video_reminder_sent_count — each entry
// is the delay (from video_reminder_started_at) at which that next email
// goes out, and the email itself. Sending stays strictly in order: a
// candidate only ever gets email N once they've already received N-1.
const REMINDERS = [
  {
    delayMs: 24 * HOUR_MS,
    subject: 'Your Mellow profile is one video away',
    heading: 'You are 90% there',
    bodyText: 'Record a quick 60-second video and your profile goes live immediately. Employers are already browsing.',
    ctaLabel: 'Add my video',
    illustration: 'Flexible.PNG',
    greeting: true,
  },
  {
    delayMs: 3 * DAY_MS,
    subject: 'One video is all it takes',
    heading: 'Employers are looking for someone like you',
    bodyText: 'Your profile is saved but not yet visible to employers. All it takes is a video to go live.',
    ctaLabel: 'Complete my profile',
    illustration: 'Easy_stuff.png',
    greeting: true,
  },
  {
    delayMs: 7 * DAY_MS,
    subject: 'Your Mellow profile is waiting for you',
    heading: 'One step away from being discovered',
    bodyText: 'You set up your profile on Mellow but never went live. Roles are being posted and employers are actively looking for talent. Do not miss out.',
    ctaLabel: 'Go live now',
    illustration: 'thinking2.png',
    greeting: true,
  },
]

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
    const candidates = unwrap(
      await supabase
        .from('candidate_profiles')
        .select('id, video_reminder_started_at, video_reminder_sent_count')
        .eq('is_live', false)
        .not('video_reminder_started_at', 'is', null)
        .lt('video_reminder_sent_count', REMINDERS.length),
    )

    let sent = 0
    for (const candidate of candidates) {
      const reminder = REMINDERS[candidate.video_reminder_sent_count]
      const elapsedMs = Date.now() - new Date(candidate.video_reminder_started_at).getTime()
      if (elapsedMs < reminder.delayMs) continue

      // Claims this specific reminder step atomically before sending —
      // conditioned on video_reminder_sent_count still matching what was
      // just read, so two overlapping runs can't both send reminder N for
      // the same candidate (one would see its own update change 0 rows,
      // since the other already advanced the count).
      const { data: claimed } = await supabase
        .from('candidate_profiles')
        .update({ video_reminder_sent_count: candidate.video_reminder_sent_count + 1 })
        .eq('id', candidate.id)
        .eq('video_reminder_sent_count', candidate.video_reminder_sent_count)
        .select('id')
        .maybeSingle()
      if (!claimed) continue

      const { email, fullName } = await getCandidateContact(supabase, candidate.id)

      await sendEmail({
        type: 'video-reminder',
        to: email,
        subject: reminder.subject,
        html: renderEmailHtml({
          heading: reminder.heading,
          bodyText: reminder.greeting
            ? `Hey ${escapeHtml(firstNameOf(fullName))},<br /><br />${reminder.bodyText}`
            : reminder.bodyText,
          ctaLabel: reminder.ctaLabel,
          ctaUrl: `${SITE_URL}/profile/edit#video-section`,
          signOff: true,
          illustration: reminder.illustration,
        }),
      })

      sent += 1
    }

    res.statusCode = 200
    res.end(JSON.stringify({ success: true, remindersSent: sent }))
  } catch (err) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: err.message }))
  }
}
