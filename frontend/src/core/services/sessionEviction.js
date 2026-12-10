// Pure helpers for the "your account was opened on another device" countdown.
export const POLL_OK_MS = 45_000
export const POLL_EVICTING_MS = 10_000
export const FLUSH_TIMEOUT_MS = 20_000
export const SHARED_NOTICE_INTERVAL_MS = 120_000
export const SHARED_NOTICE_CHECK_MS = 5_000
// The reminder waits for this much silence (no keys, taps or clicks) so it never covers
// the screen while someone is scanning; it appears once they stop.
export const SHARED_QUIET_MS = 8_000
export const SHARED_COUNT_KEY = 'wms-shared-notice-count'
export const SHARED_LOCK_FIRST_S = 5
export const SHARED_LOCK_MAX_S = 60
export const HELD_RETRY_MS = 15_000
export const REPLACED_NOTICE_KEY = 'wms-session-replaced'

export function pollDelayMs(evicting) {
  return evicting ? POLL_EVICTING_MS : POLL_OK_MS
}

/** Whole seconds left until `deadlineMs`, never negative. */
export function secondsRemaining(deadlineMs, nowMs) {
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000))
}

/**
 * Deadline implied by a server status. Keeps the earlier of the current and the new
 * deadline so a slow poll can never extend the countdown.
 */
export function nextDeadline(currentDeadline, status, nowMs) {
  if (!status || status.state === 'ok') return null
  if (status.state === 'expired') return nowMs
  const fromServer = nowMs + Number(status.secondsLeft || 0) * 1000
  return currentDeadline == null ? fromServer : Math.min(currentDeadline, fromServer)
}

export function formatCountdown(seconds) {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * What to do when the countdown reaches zero. Pending work that could not be sent
 * (no connection, server errors) holds the sign-out so nothing is lost; the user can
 * export it, retry, or sign out anyway.
 */
export function decideAtDeadline({ pending }) {
  return pending > 0 ? 'hold' : 'logout'
}

/**
 * The reminder shows as soon as the account is shared, then again every interval after it
 * is dismissed, but only once the user has stopped working for `quietMs` (no scan in progress).
 */
export function shouldShowSharedNotice({
  shared, visible, lastDismissedAt, now, lastActivityAt = 0,
  intervalMs = SHARED_NOTICE_INTERVAL_MS, quietMs = SHARED_QUIET_MS,
}) {
  return Boolean(shared) && !visible
    && now - lastDismissedAt >= intervalMs
    && now - lastActivityAt >= quietMs
}

/**
 * Seconds the reminder blocks the screen (without signing out): 5, 10, 20, 40, then 60.
 * Each reminder in a row takes longer to dismiss, so fixing the cause is cheaper than
 * ignoring it.
 */
export function sharedLockSeconds(timesShown) {
  const n = Math.max(1, Math.floor(timesShown))
  return Math.min(SHARED_LOCK_MAX_S, SHARED_LOCK_FIRST_S * 2 ** (n - 1))
}
