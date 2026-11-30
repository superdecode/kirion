/** Consecutive network failures (no HTTP response) that mark the link as unusable. */
export const OFFLINE_FAILURE_THRESHOLD = 3;
export const PROBE_INTERVAL_MS = 10_000;
export const UNSTABLE_REASON = 'unstable';

let consecutiveFailures = 0;

/**
 * @param {number} failures consecutive network failures
 * @returns {boolean}
 */
export function shouldGoOffline(failures) {
  return failures >= OFFLINE_FAILURE_THRESHOLD;
}

/**
 * Registers one network failure.
 * @returns {boolean} true when the failure streak just reached the offline threshold
 */
export function recordNetworkFailure() {
  consecutiveFailures += 1;
  return shouldGoOffline(consecutiveFailures) && consecutiveFailures === OFFLINE_FAILURE_THRESHOLD;
}

export function recordNetworkSuccess() {
  consecutiveFailures = 0;
}

/**
 * Any HTTP answer, even an error status, proves the backend is reachable.
 * @param {{ reachable: boolean } | null | undefined} result
 * @returns {boolean} true when the app may return to online
 */
export function nextProbeResult(result) {
  return Boolean(result && result.reachable);
}

/**
 * Probes the unauthenticated health route with plain fetch, so the axios
 * interceptors (and their failure counter) are not involved.
 * @param {string} baseURL api base URL ending in a slash
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ reachable: boolean }>}
 */
export async function probeBackend(baseURL, fetchImpl = fetch) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      await fetchImpl(`${baseURL}health`, { cache: 'no-store', signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    return { reachable: true };
  } catch {
    return { reachable: false };
  }
}
