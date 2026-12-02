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
 * @returns {boolean} true while the failure streak is at or above the offline threshold
 */
export function recordNetworkFailure() {
  consecutiveFailures += 1;
  return shouldGoOffline(consecutiveFailures);
}

export function getNetworkFailureCount() {
  return consecutiveFailures;
}

/**
 * True while the app is offline because of repeated network failures and the
 * backend probe must run. Reads only the dedicated cause field, which no other
 * connection update overwrites.
 * @param {{ status: string, manualOffline: boolean, autoOfflineCause: string|null }} state
 */
export function shouldProbe(state) {
  return state.status === 'offline' && !state.manualOffline && state.autoOfflineCause === UNSTABLE_REASON;
}

export function recordNetworkSuccess() {
  consecutiveFailures = 0;
}

export const resetNetworkFailures = recordNetworkSuccess;

/**
 * Only an ok answer proves the backend serves requests (a 502 or a captive
 * portal page does not).
 * @param {{ reachable: boolean } | null | undefined} result
 * @returns {boolean} true when the app may return to online
 */
export function nextProbeResult(result) {
  return Boolean(result && result.reachable);
}

/**
 * Probes the unauthenticated health route with plain fetch, so the axios
 * interceptors (and their failure counter) are not involved. The body must be
 * the JSON {status:'ok'} the backend returns.
 * @param {string} baseURL api base URL ending in a slash
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ reachable: boolean }>}
 */
export async function probeBackend(baseURL, fetchImpl = fetch) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const response = await fetchImpl(`${baseURL}health`, { cache: 'no-store', signal: ctrl.signal });
      if (!response || !response.ok) return { reachable: false };
      // GET /api/health answers JSON {status:'ok',...} (backend/src/server.js). A captive
      // portal or proxy page can answer 200 with HTML, which must not count.
      const body = await response.json();
      return { reachable: Boolean(body) && body.status === 'ok' };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { reachable: false };
  }
}
