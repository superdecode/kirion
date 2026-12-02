/**
 * Offline refetch guard. While offline, a refetch answered from an older
 * snapshot would replace newer on-screen data (added with setQueryData after a
 * POST response), so counters drop and re-scans get accepted. If the query
 * already holds data, keep it; otherwise run the normal (snapshot) path.
 *
 * @template T
 * @param {{ getQueryData: (key: unknown) => T | undefined }} qc
 * @param {unknown} queryKey
 * @param {() => boolean} isOffline
 * @param {() => Promise<T>} fetcher
 * @returns {Promise<T>}
 */
export function keepOnScreenWhenOffline(qc, queryKey, isOffline, fetcher) {
  if (isOffline()) {
    const current = qc.getQueryData(queryKey)
    if (current !== undefined) return Promise.resolve(current)
  }
  return fetcher()
}
