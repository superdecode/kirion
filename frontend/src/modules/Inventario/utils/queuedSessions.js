/**
 * Inventory sessions saved offline that are still waiting in the sync queue.
 * The Registros list comes from the server, so these are invisible there until
 * the queue drains; this summarizes them for a notice above the list.
 *
 * @param {Array<{type: string, payload?: {scans?: unknown[]}}>} moduleQueue
 * @returns {{ sessions: number, scans: number }}
 */
export function queuedInventorySessions(moduleQueue) {
  let sessions = 0
  let scans = 0
  for (const item of moduleQueue || []) {
    if (item?.type !== 'inventario_session') continue
    sessions += 1
    scans += Array.isArray(item.payload?.scans) ? item.payload.scans.length : 0
  }
  return { sessions, scans }
}
