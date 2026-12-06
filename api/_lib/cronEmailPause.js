// TEMPORARY NUDGE/REMINDER PAUSE — search "isCronEmailPaused" to find every
// place it applies.
//
// Pauses the scheduled nudge and reminder emails (the crons in api/cron/ that
// chase candidates or employers) to keep room under Resend's 100-a-day limit
// for messages, notifications and other emails triggered by a user action.
// Those, the welcome emails and the weekly digests are NOT affected.
//
// It lapses by itself at 2026-12-06 23:00 UTC (2:00 AM Bahrain, 7 December):
// from then on the crons run normally again. A cron skipped while paused loses
// nothing — each one queries by "not sent yet", so anyone due is picked up on
// the next run. Delete this file and its uses afterwards.
const PAUSED_UNTIL_UTC = '2026-12-06T23:00:00Z'

export function isCronEmailPaused(now = new Date()) {
  return now.getTime() < Date.parse(PAUSED_UNTIL_UTC)
}
