import { kvGet, kvSet } from './kvStore.js';

const SNAP_PREFIX = 'snap:';

/**
 * A failure counts as "network" when the server never answered:
 * axios errors without `response`, local cooldown rejections and timeouts.
 * @param {any} error
 * @returns {boolean}
 */
function isNetworkFailure(error) {
  return !(error && error.response);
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
 * @param {{ maxAgeMs?: number, forceFresh?: boolean }} [opts] forceFresh rethrows
 *   network failures instead of falling back to the snapshot.
 * @returns {Promise<T>}
 */
export async function cachedGet(key, fetcher, opts = {}) {
  try {
    const data = await fetcher();
    try {
      await kvSet(`${SNAP_PREFIX}${key}`, { data, fetchedAt: Date.now() });
    } catch {
      // Snapshot write failure must not break a successful fetch.
    }
    return data;
  } catch (error) {
    if (opts.forceFresh || !isNetworkFailure(error)) throw error;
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
