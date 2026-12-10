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
 * Background refresh while a scan screen is open. These lists (hundreds of rows) were
 * re-downloaded every 15-30 s per device even with a single operator, which dominated
 * database egress. Own scans update the screen immediately (optimistic update plus
 * invalidation after each scan), so this only controls how fast scans made on OTHER
 * devices appear.
 */
export const SCAN_POLL_MS = {
  /** Receiving: all lines of the order being validated. */
  RECEPCION_LINES: 60_000,
  /** Receiving: scan events of the order being validated. */
  RECEPCION_EVENTS: 90_000,
  /** Dispatch by destination: all scans of the open folio. */
  DESPACHO_SCANS: 60_000,
}
