// Vercel Cron target — see the "crons" entry in vercel.json (01:00 UTC daily,
// an hour after Resend's daily limit resets). Sends the emails saved in
// failed_emails (migration 0099) again, oldest first, and marks each one
// retried once Resend accepts it. One that is refused again stays unretried
// for the next run, until it is MAX_AGE_DAYS old; after that it is left in the
// table but no longer sent, since the news in it is stale.
//
// Sends with postToResend, not sendEmail, so a refusal here doesn't save a
// second copy of the same email.

import { postToResend } from '../_lib/resend.js'
import { getServiceClient, unwrap } from '../_lib/db.js'

const MAX_AGE_DAYS = 7
// Stays under Resend's per-second request limit.
const PACE_MS = 600
// vercel.json gives this function 60s; anything not reached waits a day.
const TIME_BUDGET_MS = 50 * 1000

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')

  if (req.method !== 'GET') {
    res.statusCode = 405
    res.end(JSON.stringify({ error: 'Method not allowed' }))
    return
  }

  // Fails closed — a missing CRON_SECRET is a misconfiguration, not a reason
  // to let this endpoint (which emails real people) run open.
  if (!process.env.CRON_SECRET) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: 'CRON_SECRET is not configured on the server' }))
    return
  }
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    res.statusCode = 401
    res.end(JSON.stringify({ error: 'Unauthorized' }))
    return
  }

  const supabase = getServiceClient()
  const startedAt = Date.now()
  const oldest = new Date(startedAt - MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString()

  try {
    const due = unwrap(
      await supabase
        .from('failed_emails')
        .select('id, payload')
        .eq('retried', false)
        .gte('created_at', oldest)
        .order('created_at', { ascending: true })
        .limit(100),
    )

    let sent = 0
    let failed = 0
    for (const email of due) {
      if (Date.now() - startedAt > TIME_BUDGET_MS) break

      // Claims the row before sending, so two overlapping runs can't both send
      // it. Released again below if the send fails.
      const { data: claimed } = await supabase
        .from('failed_emails')
        .update({ retried: true, retried_at: new Date().toISOString() })
        .eq('id', email.id)
        .eq('retried', false)
        .select('id')
        .maybeSingle()
      if (!claimed) continue

      try {
        await postToResend(email.payload)
        sent += 1
      } catch (err) {
        failed += 1
        await supabase
          .from('failed_emails')
          .update({ retried: false, retried_at: null, error_code: err.code || 'no response' })
          .eq('id', email.id)
        console.error('retry-failed-emails: still failing:', email.id, err.message)
        // Out of quota: every remaining send would be refused too.
        if (/_quota_exceeded/.test(err.code || '')) break
      }

      await new Promise((resolve) => setTimeout(resolve, PACE_MS))
    }

    res.statusCode = 200
    res.end(JSON.stringify({ success: true, due: due.length, sent, failed }))
  } catch (err) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: err.message }))
  }
}
