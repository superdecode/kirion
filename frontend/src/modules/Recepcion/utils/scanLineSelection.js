/**
 * Choose which expected line a scanned code should consume.
 *
 * `claimedIds` holds line ids already consumed by scans that are still in
 * flight or whose React state has not rendered yet. Without it, two quick
 * scans of the same code both see the line as pending (the render-time index
 * is stale) and the second one is accepted instead of flagged as duplicate.
 *
 * @param {Array<{id: string, estado_validacion?: string}>} matchingLines
 * @param {ReadonlySet<string>} claimedIds
 * @returns {{ pending: object|null, matched: object|null, isDuplicate: boolean }}
 */
export function pickScanLine(matchingLines, claimedIds) {
  const pending = matchingLines.find(
    (line) => line.estado_validacion !== 'validada' && !claimedIds.has(line.id)
  ) || null
  return {
    pending,
    matched: pending || matchingLines[0] || null,
    isDuplicate: matchingLines.length > 0 && pending === null,
  }
}
