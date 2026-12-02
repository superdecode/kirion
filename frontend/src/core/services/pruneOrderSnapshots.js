import { kvKeys, kvDel, kvGet, kvSet } from '../offline/kvStore'
import { OFFLINE_FOLIO_PREFIX } from '../../modules/Despacho/utils/offlineFolio'

export const ORDER_SNAPSHOT_MAX_AGE_MS = 48 * 60 * 60 * 1000

// recepcion:{summary|lines|events}:<id> and despacho:folio:<id> / despacho:folio-scans:<id>
const ORDER_KEY = /^snap:(recepcion:(summary|lines|events)|despacho:folio(-scans)?):(.+)$/

/** @returns {boolean} true when the key is a per-order/folio snapshot that can be pruned. */
export function isPrunableOrderKey(key) {
  const match = ORDER_KEY.exec(key)
  // A temp folio snapshot is the only copy of a folio still waiting for its create.
  return Boolean(match) && !match[4].startsWith(OFFLINE_FOLIO_PREFIX)
}

export const PRUNE_MARKER_KEY = 'prune-last-run'
export const PRUNE_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000

const defaultKv = { kvKeys, kvDel, kvGet, kvSet }

async function lastRun(kv) {
  try {
    const value = await kv.kvGet(PRUNE_MARKER_KEY)
    return typeof value === 'number' ? value : 0
  } catch {
    return 0
  }
}

/**
 * Deletes per-order snapshots whose stored `fetchedAt` is older than 48 h.
 * Runs at most once per 24 h (marker 'prune-last-run'): the snapshots are written by
 * cachedGet, so there is no index to consult and each run has to open the envelopes.
 * Only keys whose name matches are read, one at a time, and nothing is retained between
 * reads so large envelopes can be garbage collected right away.
 * Returns how many were removed. Meant to run fire-and-forget on mount.
 * @param {number} [now]
 * @param {{kvKeys: Function, kvDel: Function, kvGet: Function, kvSet: Function}} [kv]
 * @returns {Promise<number>}
 */
export async function pruneOrderSnapshots(now = Date.now(), kv = defaultKv) {
  if (now - (await lastRun(kv)) < PRUNE_MIN_INTERVAL_MS) return 0
  const keys = (await kv.kvKeys('snap:')).filter(isPrunableOrderKey)
  let removed = 0
  for (const key of keys) {
    const fetchedAt = await kv.kvGet(key).then((snap) => snap?.fetchedAt)
    if (typeof fetchedAt === 'number' && now - fetchedAt > ORDER_SNAPSHOT_MAX_AGE_MS) {
      await kv.kvDel(key)
      removed += 1
    }
  }
  await kv.kvSet(PRUNE_MARKER_KEY, now)
  return removed
}
