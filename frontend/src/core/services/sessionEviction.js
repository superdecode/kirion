// Pure helpers for the "your account was opened on another device" countdown.
export const POLL_OK_MS = 45_000
export const POLL_EVICTING_MS = 10_000
export const FLUSH_TIMEOUT_MS = 20_000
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
