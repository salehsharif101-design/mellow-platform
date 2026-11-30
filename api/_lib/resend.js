// Thin wrapper around the Resend HTTP API — avoids adding the `resend`
// package as a dependency for a single POST call.

import { getServiceClient } from './db.js'

// RESEND_FROM must be either onboarding@resend.dev (works with no setup, but
// Resend restricts recipients until a domain is verified) or an address on a
// domain verified in the Resend dashboard, e.g. hello@joinmellow.xyz.
const FROM = process.env.RESEND_FROM || 'Mellow <onboarding@resend.dev>'

// One request to Resend, no queueing. A non-2xx response throws with
// `status` and `code` (e.g. "429 daily_quota_exceeded") set on the error.
export async function postToResend(message) {
  if (!process.env.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY is not configured on the server')
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(message),
  })

  if (!res.ok) {
    const body = await res.text()
    let name = ''
    try {
      name = JSON.parse(body).name || ''
    } catch {
      // Not JSON (e.g. a gateway error page): the status alone will do.
    }
    const err = new Error(`Resend request failed (${res.status}): ${body}`)
    err.status = res.status
    err.code = `${res.status} ${name}`.trim()
    throw err
  }

  return res.json()
}

// When Resend refuses an email it is saved to failed_emails (migration 0099)
// and this returns { queued: true } instead of throwing: from then on
// api/cron/retry-failed-emails.js owns delivering it. Not throwing is what
// stops a caller that retries its own failures from sending it a second time,
// and lets a cron carry on to its remaining recipients. If it can't be saved,
// the error is thrown so the caller handles it as before.
//
// `type` is a short label stored with a failed email to say what it was.
export async function sendEmail({ to, subject, html, type }) {
  const message = { from: FROM, to, subject, html }
  try {
    return await postToResend(message)
  } catch (err) {
    // No status means Resend never answered (or no API key), not a refusal.
    if (err.status && (await saveFailedEmail(message, type, err.code))) return { queued: true }
    throw err
  }
}

async function saveFailedEmail(message, type, errorCode) {
  try {
    const { error } = await getServiceClient()
      .from('failed_emails')
      .insert({
        recipient_email: [].concat(message.to).join(', '),
        subject: message.subject,
        email_type: type || null,
        payload: message,
        error_code: errorCode,
      })
    if (error) throw new Error(error.message)
    console.error(`Email (${type}) refused by Resend (${errorCode}), saved for retry`)
    return true
  } catch (err) {
    console.error(`Email (${type}) refused by Resend (${errorCode}) and could not be saved:`, err.message)
    return false
  }
}
