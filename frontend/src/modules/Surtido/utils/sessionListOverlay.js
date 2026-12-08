/**
 * Overlay unsynced local scan progress onto the side-panel order list.
 *
 * The list comes from the server (cached); while offline, or while scans are
 * still queued, it knows nothing about boxes scanned locally, so the panel kept
 * showing the old pending counts. Local progress only ever raises the scanned
 * count, never lowers it.
 *
 * @param {Array<object>} records server rows (outbound_order_no, total_scanned, total_expected, status)
 * @param {Record<string, {scanned: number, expected: number}>} localProgress
 * @param {{ active: boolean, exclude?: string|null }} options
 */
export function overlayLocalProgress(records, localProgress, { active, exclude = null }) {
  if (!active) return records
  const known = new Set()
  const merged = records.map((record) => {
    const obc = record.outbound_order_no
    known.add(obc)
    const local = localProgress?.[obc]
    if (!local) return record
    const expected = Number(record.total_expected) > 0 ? Number(record.total_expected) : local.expected
    const scanned = Math.max(Number(record.total_scanned) || 0, local.scanned || 0)
    const complete = expected > 0 && scanned >= expected
    return {
      ...record,
      total_scanned: scanned,
      total_expected: expected,
      status: complete ? 'complete' : record.status,
    }
  })
  const localOnly = Object.entries(localProgress || {})
    .filter(([obc]) => !known.has(obc) && obc !== exclude)
    .map(([obc, local]) => ({
      id: `local-${obc}`,
      outbound_order_no: obc,
      total_scanned: local.scanned || 0,
      total_expected: local.expected || 0,
      status: local.expected > 0 && local.scanned >= local.expected ? 'complete' : 'open',
    }))
  return [...merged, ...localOnly]
}
