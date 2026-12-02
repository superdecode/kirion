import { kvGet, kvSet } from './kvStore.js';
import { getSnapshotGeneration } from './clearSnapshots.js';

const SNAP_PREFIX = 'snap:';

/**
 * A failure counts as "network" when the server never answered:
 * axios errors without `response`, local cooldown rejections and timeouts.
 * @param {any} error
 * @returns {boolean}
 */
const UNAVAILABLE_STATUSES = [502, 503, 504];

function isNetworkFailure(error) {
  if (!(error && error.response)) return true;
  // Gateway/pool-exhaustion answers mean the backend cannot serve right now,
  // so a stored snapshot is the right answer for a read.
  return UNAVAILABLE_STATUSES.includes(error.response.status);
}

let offlineModeProbe = () => false;

/** Registered by offlineStore: true while the app is offline (manual or automatic). */
export function setOfflineModeProbe(fn) {
  offlineModeProbe = typeof fn === 'function' ? fn : () => false;
}

let manualOfflineProbe = () => false;

/** Registered by offlineStore: true only while the operator chose manual offline. */
export function setManualOfflineProbe(fn) {
  manualOfflineProbe = typeof fn === 'function' ? fn : () => false;
}

const refreshing = new Set();

/** Refetches in the background; failures are swallowed. */
function refreshSnapshot(key, fetcher) {
  // Manual offline means "do not touch the network": serve the copy only.
  if (manualOfflineProbe()) return;
  if (refreshing.has(key)) return;
  refreshing.add(key);
  const generation = getSnapshotGeneration();
  Promise.resolve()
    .then(fetcher)
    .then((data) => {
      if (generation !== getSnapshotGeneration()) return undefined;
      return kvSet(`${SNAP_PREFIX}${key}`, { data, fetchedAt: Date.now() });
    })
    .catch(() => {})
    .finally(() => refreshing.delete(key));
}

/** @param {string} key */
async function readRaw(key) {
  try {
    return await kvGet(`${SNAP_PREFIX}${key}`);
  } catch {
    return undefined;
  }
}

/**
 * Network-first GET with snapshot fallback.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fetcher
 * @param {{ maxAgeMs?: number, forceFresh?: boolean, canFallback?: () => boolean, writeInBackground?: boolean, shouldWrite?: (data: T) => boolean, onWritten?: (data: T) => void }} [opts]
 *   forceFresh rethrows network failures instead of falling back to the snapshot;
 *   canFallback returning false does the same. While offline (manual or
 *   automatic) a usable snapshot is returned first and refreshed in the background.
 * @returns {Promise<T>}
 */
export async function cachedGet(key, fetcher, opts = {}) {
  // A clearSnapshots (logout, owner change) between start and write invalidates the write.
  const generation = getSnapshotGeneration();
  if (!opts.forceFresh && offlineModeProbe() && !(opts.canFallback && !opts.canFallback())) {
    const snap = await readRaw(key);
    const fresh = snap && snap.data !== undefined
      && !(typeof opts.maxAgeMs === 'number' && Date.now() - snap.fetchedAt > opts.maxAgeMs);
    if (fresh) {
      refreshSnapshot(key, fetcher);
      return snap.data;
    }
  }
  try {
    const data = await fetcher();
    // shouldWrite lets large, frequently refetched payloads skip an unchanged write.
    const stale = generation !== getSnapshotGeneration();
    if (!stale && (opts.forceFresh || !opts.shouldWrite || opts.shouldWrite(data))) {
      // onWritten (e.g. recording a change signature) runs only after the write succeeded.
      const write = kvSet(`${SNAP_PREFIX}${key}`, { data, fetchedAt: Date.now() })
        .then(() => { if (opts.onWritten) opts.onWritten(data); });
      if (opts.writeInBackground && !opts.forceFresh) {
        // Do not hold the read path for a multi-MB write; failures are not fatal.
        write.catch(() => {});
      } else {
        try {
          await write;
        } catch (writeError) {
          // Snapshot write failure must not break a normal fetch, but a forced
          // download exists to be stored, so there it is a failure.
          if (opts.forceFresh) throw writeError;
        }
      }
    }
    return data;
  } catch (error) {
    if (opts.forceFresh || !isNetworkFailure(error)) throw error;
    if (opts.canFallback && !opts.canFallback()) throw error;
    const snap = await readRaw(key);
    if (!snap || snap.data === undefined) throw error;
    const { maxAgeMs } = opts;
    if (typeof maxAgeMs === 'number' && Date.now() - snap.fetchedAt > maxAgeMs) {
      throw error;
    }
    return snap.data;
  }
}

/**
 * @param {string} key
 * @returns {Promise<{ fetchedAt: number } | null>}
 */
export async function getSnapshotMeta(key) {
  const snap = await readRaw(key);
  return snap ? { fetchedAt: snap.fetchedAt } : null;
}

/**
 * @template T
 * @param {string} key
 * @returns {Promise<T | undefined>}
 */
export async function readSnapshot(key) {
  const snap = await readRaw(key);
  return snap ? snap.data : undefined;
}

/**
 * Stores data under a snapshot key in the same envelope cachedGet writes, for
 * records created locally (no fetch). Write failures are rethrown.
 * @param {string} key
 * @param {unknown} data
 * @returns {Promise<void>}
 */
export async function writeSnapshot(key, data) {
  await kvSet(`${SNAP_PREFIX}${key}`, { data, fetchedAt: Date.now() });
}
