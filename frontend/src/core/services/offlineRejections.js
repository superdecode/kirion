/**
 * Pure helpers for items the server rejected for good. They are never
 * discarded silently: each one becomes a dead letter kept in offlineStore.
 */

export const MAX_DEAD_LETTERS = 500

export const REJECTION_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
export const REJECTION_MAX_ENTRIES = 200

/**
 * Builds a dead letter from a queue item (DropScan `queue` or `moduleQueue`).
 * @param {object} item
 * @param {string} reason
 * @param {number} [now]
 * @returns {{ id: unknown, type: string, payload: object, reason: string, at: number }}
 */
export function queueItemToLetter(item, reason, now = Date.now()) {
  if (item?.kind === 'create_session') {
    return { id: item.id, type: 'dropscan_create_session', payload: { ...item }, reason, at: now }
  }
  if (item?.kind === 'scan') {
    return { id: item.id, type: 'dropscan_scan', payload: { ...item }, reason, at: now }
  }
  return { id: item?.id, type: item?.type || 'unknown', payload: item?.payload ?? {}, reason, at: now }
}

/** Appends a letter keeping only the newest MAX_DEAD_LETTERS. Never mutates. */
export function appendDeadLetter(list, letter) {
  return [...(list || []), letter].slice(-MAX_DEAD_LETTERS)
}

/** Text for the sync error banner. */
export function discardSummary(count) {
  return `${count} elementos descartados, revisa pendientes rechazados`
}

const REJECTION_MAPS = ['rejectedFolios', 'rejectedFolioNumeros', 'rejectedSessions']

/**
 * Drops rejection flags older than 14 days and keeps the newest 200 per map.
 * `rejectionTimes` (id -> epoch ms) is the time index; an entry without a time
 * is stamped `now` instead of being deleted. Never mutates; returns the four
 * fields of the persisted state.
 */
export function pruneRejections(state, now = Date.now()) {
  const times = { ...(state.rejectionTimes || {}) }
  for (const name of REJECTION_MAPS) {
    for (const id of Object.keys(state[name] || {})) if (times[id] == null) times[id] = now
  }
  const out = {}
  const keptIds = new Set()
  for (const name of REJECTION_MAPS) {
    const ids = Object.keys(state[name] || {})
      .filter((id) => now - times[id] <= REJECTION_MAX_AGE_MS)
      .sort((a, b) => times[b] - times[a])
      .slice(0, REJECTION_MAX_ENTRIES)
    ids.forEach((id) => keptIds.add(id))
    out[name] = Object.fromEntries(ids.map((id) => [id, state[name][id]]))
  }
  out.rejectionTimes = Object.fromEntries(Object.entries(times).filter(([id]) => keptIds.has(id)))
  return out
}
