import { kvKeys, kvDel } from './kvStore.js';
import { resetSignatures } from './signatureRegistry.js';

/** Owner stamp of the stored snapshots; deliberately outside the snap: prefix. */
export const SNAP_OWNER_KEY = 'snap-owner';

/**
 * Snapshot of a folio created offline that is still waiting for its create: the
 * only copy of that folio. Never cleared (401, owner change or logout); it is
 * removed by the sync once the folio exists on the server.
 */
export const TEMP_FOLIO_SNAPSHOT_PREFIX = 'snap:despacho:folio:offline-f-';

let generation = 0;

/**
 * Bumped by every clearSnapshots. Writers (cachedGet) capture it before they
 * start and skip their write when it changed, so a fetch that began before the
 * clear cannot recreate the previous user's data.
 */
export function getSnapshotGeneration() {
  return generation;
}

/**
 * Removes every stored snapshot (catalogs, folios, operator PIN hashes, shift meta)
 * except the temp folio snapshots, resets the owner stamp and the change signatures.
 * Callers decide WHEN to clear: authStore skips it on a 401 while the current owner
 * still has pending queue items. The pending-sync queues and dead letters live
 * elsewhere and are not touched.
 * @returns {Promise<void>}
 */
export async function clearSnapshots() {
  generation += 1;
  resetSignatures();
  try {
    const keys = await kvKeys('snap:');
    const doomed = keys.filter((k) => !k.startsWith(TEMP_FOLIO_SNAPSHOT_PREFIX));
    await Promise.all([...doomed, SNAP_OWNER_KEY].map((k) => kvDel(k)));
  } catch {
    // Best effort: a storage failure must not block logout.
  }
}
