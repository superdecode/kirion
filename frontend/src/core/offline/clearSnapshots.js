import { kvKeys, kvDel } from './kvStore.js';

/**
 * Removes every stored snapshot (catalogs, folios, operator PIN hashes, shift meta).
 * Called on explicit logout so the next user of a shared device never sees them.
 * The pending-sync queues live elsewhere and are not touched.
 * @returns {Promise<void>}
 */
export async function clearSnapshots() {
  try {
    const keys = await kvKeys('snap:');
    await Promise.all(keys.map((k) => kvDel(k)));
  } catch {
    // Best effort: a storage failure must not block logout.
  }
}
