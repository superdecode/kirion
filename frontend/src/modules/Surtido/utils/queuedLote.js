/**
 * Order snapshots derived from lote commits still waiting in the offline queue.
 *
 * Confirming a lote offline clears the local draft (the payload is safe in the
 * queue), so the side panel, which reads the draft plus server state, showed
 * those orders as untouched until the queue synced. This rebuilds their counts
 * from the queued payloads, in the same shape as the server's order-state rows.
 *
 * @param {Array<{type: string, payload?: {orders?: Array<object>}}>} moduleQueue
 * @returns {Map<string, {outbound_order_no: string, total_scanned: number, total_expected: number, locked: boolean, completed_at: string|null, pendingSync: true}>}
 */
export function queuedLoteSnapshots(moduleQueue) {
  const snapshots = new Map()
  for (const item of moduleQueue || []) {
    if (item?.type !== 'lote_commit') continue
    for (const order of item.payload?.orders || []) {
      const obc = order.outbound_order_no
      if (!obc) continue
      const events = order.events || []
      const ok = events.filter((e) => e.scan_result === 'ok')
      const previous = snapshots.get(obc)
      const scanned = (previous?.total_scanned || 0) + ok.length
      const expected = Number(order.total_expected) || previous?.total_expected || 0
      const lastAt = ok.map((e) => e.scanned_at).filter(Boolean).sort().at(-1) || previous?.completed_at || null
      snapshots.set(obc, {
        outbound_order_no: obc,
        total_scanned: scanned,
        total_expected: expected,
        locked: expected > 0 && scanned >= expected,
        completed_at: lastAt,
        pendingSync: true,
      })
    }
  }
  return snapshots
}

/** Server rows win; queued snapshots only fill orders the server has not reported yet. */
export function mergeSnapshots(serverSnapshots, queuedSnapshots) {
  const merged = new Map(serverSnapshots)
  for (const [obc, snapshot] of queuedSnapshots) {
    if (!merged.has(obc)) merged.set(obc, snapshot)
  }
  return merged
}
