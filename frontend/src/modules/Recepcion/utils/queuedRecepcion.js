/**
 * Boxes scanned offline that are still in the sync queue, per order id.
 *
 * The order lists and cards read counts from the server (or its cache), which
 * know nothing about queued scans. Read from the live queue: it shrinks as it
 * syncs, so these never double up with the server's own counts.
 *
 * @param {Array<{type: string, payload?: {orderId?: string|number}}>} moduleQueue
 * @returns {Record<string, number>}
 */
export function queuedRecepcionBoxCounts(moduleQueue) {
  const counts = {}
  for (const item of moduleQueue || []) {
    if (item?.type !== 'recepcion_scan') continue
    const orderId = item.payload?.orderId
    if (orderId == null) continue
    const key = String(orderId)
    counts[key] = (counts[key] || 0) + 1
  }
  return counts
}
