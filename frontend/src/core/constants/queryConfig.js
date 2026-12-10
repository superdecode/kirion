/**
 * Shared staleTime constants for React Query.
 * Use these instead of magic numbers so intent is clear across modules.
 */
export const STALE = {
  /** Real-time / very frequently changing data (10 s). */
  LIVE: 10_000,
  /** Standard data that changes throughout the day (30 s). */
  SHORT: 30_000,
  /** Moderately changing data — order lists, session data (1 min). */
  MEDIUM: 60_000,
  /** Catalog / reference data that rarely changes mid-session (2 min). */
  CATALOG: 2 * 60_000,
  /** Per-session / session-bound data (5 min — matches QueryClient default). */
  DEFAULT: 5 * 60_000,
  /** Stable master data that almost never changes (10 min). */
  LONG: 10 * 60_000,
  /** Truly static data — structure fixed after upload, never changes mid-session (30 min). */
  FROZEN: 30 * 60_000,
}

/**
 * How often a scan screen asks the tiny "did anything change" endpoint. The full list is
 * downloaded only when the answer moved (see core/services/pulseTracker.js), so this is
 * cheap and can be frequent: it sets how fast scans made on OTHER devices appear.
 */
export const SCAN_PULSE_MS = {
  RECEPCION: 20_000,
  // Despacho shares the general per-IP rate limit (1200 / 15 min) with everything else;
  // 30 s keeps the request count where the old 30 s scans poll left it.
  DESPACHO: 30_000,
}
