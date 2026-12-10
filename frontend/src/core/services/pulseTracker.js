// Bookkeeping for "download the list again only when it changed".
//
// A scan screen asks a tiny endpoint for { count, digest } of what OTHER operators did,
// compares it with the value recorded when the list was last downloaded, and re-downloads
// only on a difference. A slow safety refresh covers changes the probe cannot see
// (someone editing the viewer's own rows).

// Bounds how stale a screen can get on changes the probe cannot see (another device
// editing the viewer's own rows, or one login shared by several scanners).
const DEFAULT_BACKSTOP_MS = 2 * 60 * 1000
// Recorded when the probe could not be read at download time: no pulse equals it, so the
// next successful probe triggers one download and establishes a real baseline.
const UNKNOWN = '__unknown__'

const keyOf = (pulse) => (pulse === undefined || pulse === null ? null : JSON.stringify(pulse))

export function createPulseTracker({ backstopMs = DEFAULT_BACKSTOP_MS, now = () => Date.now() } = {}) {
  let baseline = null
  let syncedAt = 0

  return {
    record(pulse) {
      baseline = pulse === UNKNOWN ? UNKNOWN : keyOf(pulse)
      syncedAt = now()
    },
    shouldRefetch(pulse) {
      // Nothing downloaded yet: the list query itself is about to load it.
      if (baseline === null) return false
      if (now() - syncedAt >= backstopMs) return true
      return keyOf(pulse) !== baseline
    },
    reset() {
      baseline = null
      syncedAt = 0
    },
  }
}

/**
 * Wraps a list download so the baseline always matches the data on screen.
 * The probe is read BEFORE the data: a change landing in between is then reported by the
 * next probe (one extra download at worst) instead of being swallowed.
 */
export async function fetchWithPulseBaseline({
  tracker,
  fetchPulse,
  fetchData,
  canProbe = () => true,
  select = (pulse) => pulse,
}) {
  let pulse = null
  if (canProbe()) {
    try {
      pulse = select(await fetchPulse())
    } catch {
      pulse = null
    }
  }
  const data = await fetchData()
  tracker.record(pulse ?? UNKNOWN)
  return data
}

const TRANSIENT_STATUSES = new Set([401, 429, 502, 503, 504])

/**
 * True when the probe endpoint itself is failing for a lasting reason (not found,
 * forbidden, server error). The screen then falls back to refetching its lists so it
 * never freezes. Overload, throttling, a lost connection or an ended session are not
 * "broken": refetching then would only pile load onto a struggling backend.
 */
export function isPulseBroken(error) {
  const status = error?.response?.status
  if (!status) return false
  return !TRANSIENT_STATUSES.has(status)
}
