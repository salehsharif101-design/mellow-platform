// In-memory cache for page data, scoped to the current SPA session (resets
// on a hard page reload). Lets a page render instantly from the last-known
// data when a user navigates back to it, while a fresh fetch runs in the
// background to bring it up to date. Shared by every page that opts into
// this pattern (dashboards, talent feed, roles, team, messages, etc.) — keys
// are namespaced per page (e.g. `employer:${userId}`, `talent:${userId}`) so
// unrelated pages never collide.
const cache = new Map()
// Goes up every time the user changes something.
let changes = 0

// Not fetched data (how far the talent feed was scrolled), so never discarded.
const VIEW_STATE = ['talent-shown']

// Employer pages that changes to applicants, shortlists and messages can't
// affect, so those stay instant.
export const KEEP_ROLE_LIST = ['roles', 'team', 'new-role']

export function getCachedDashboard(key) {
  return cache.get(key) || null
}

// A page that fetches its data passes the stamp it took before fetching: if
// something changed in the meantime, the result may be the old data, so it
// isn't saved.
export function cacheStamp() {
  return changes
}

export function setCachedDashboard(key, data, stamp) {
  if (stamp !== undefined && stamp !== changes) return
  cache.set(key, data)
}

// Call after anything the user does that changes data: showing a short loading
// state is better than showing the old data. `keep` and `only` take page names,
// the part of a key before the colon.
export function discardCachedPages({ keep = [], only } = {}) {
  changes += 1
  for (const key of cache.keys()) {
    const page = key.split(':')[0]
    if (VIEW_STATE.includes(page) || keep.includes(page) || (only && !only.includes(page))) continue
    cache.delete(key)
  }
}

// For a page that already shows its own change: brings its saved copy in step.
export function updateCachedPage(key, update) {
  const data = cache.get(key)
  if (data) cache.set(key, update(data))
}

export function discardAfterMessage(senderId, recipientId) {
  discardCachedPages({ keep: [...KEEP_ROLE_LIST, 'talent', 'applicants', 'shortlist', 'rejected'] })
  // The only thing a message changes on the talent feed.
  updateCachedPage(`talent:${senderId}`, (feed) => ({
    ...feed,
    messagedUserIds: [...new Set([...feed.messagedUserIds, recipientId])],
  }))
}

// Generic aliases — identical behavior, less dashboard-specific naming for
// use on non-dashboard pages.
export const getCachedPage = getCachedDashboard
export const setCachedPage = setCachedDashboard
