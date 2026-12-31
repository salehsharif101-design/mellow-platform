// The "Mellow picks" email opens the quick screen itself. A signed-out employer
// is sent to sign in and then back there. Only that one address is carried
// through sign-in, so the `next` parameter can't send anyone elsewhere.
const PICKS_PATH = /^\/employer\/talent\?recommended=[0-9a-f-]{36}$/

export function picksReturnPath(value) {
  return value && PICKS_PATH.test(value) ? value : null
}
