import { kvGet, kvSet, kvKeys } from './kvStore.js';
import { clearSnapshots, SNAP_OWNER_KEY } from './clearSnapshots.js';
import { sameOwner, normalizeOwner } from './currentOwner.js';

export { ownerFromUser, sameOwner } from './currentOwner.js';

/** @returns {Promise<{ tenantId: unknown, userId: unknown } | undefined>} */
export async function readSnapshotOwner() {
  try {
    return await kvGet(SNAP_OWNER_KEY);
  } catch {
    return undefined;
  }
}

/**
 * Makes the stored snapshots belong to `owner`. Snapshots are cleared first when
 * another user's stamp is present, and also when there is NO stamp but snapshots
 * exist (legacy data of unknown origin is foreign, never trusted). Best effort,
 * never throws.
 * @param {{ tenantId: unknown, userId: unknown } | null} owner
 */
export async function ensureSnapshotOwner(owner) {
  if (!owner) return;
  try {
    const stored = await readSnapshotOwner();
    if (stored ? !sameOwner(stored, owner) : (await kvKeys('snap:')).length > 0) {
      await clearSnapshots();
    }
    await kvSet(SNAP_OWNER_KEY, owner);
  } catch {
    // Storage failure must not block login or a download.
  }
}

/** App boot: stamp the snapshots from the persisted user. */
export async function bootSnapshotOwner(user) {
  await ensureSnapshotOwner(normalizeOwner(user));
}
