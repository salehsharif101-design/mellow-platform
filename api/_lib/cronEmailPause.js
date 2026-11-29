// Temporary: pauses the cron-driven emails for one day (UTC) to keep room
// under Resend's 100-a-day limit for messages, notifications and other
// emails triggered by something a user did. It lapses by itself at 00:00 UTC;
// delete this file and its uses afterwards.
const PAUSED_DATE_UTC = '2026-11-29'

export function isCronEmailPaused(now = new Date()) {
  return now.toISOString().slice(0, 10) === PAUSED_DATE_UTC
}
