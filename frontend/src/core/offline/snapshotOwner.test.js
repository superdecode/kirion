import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { kvSet, kvGet } from './kvStore.js';
import { clearSnapshots } from './clearSnapshots.js';
import { ensureSnapshotOwner, readSnapshotOwner, ownerFromUser, sameOwner, bootSnapshotOwner } from './snapshotOwner.js';

const A = { tenantId: 'acme', userId: 1 };
const B = { tenantId: 'acme', userId: 2 };

describe('snapshot owner', () => {
  beforeEach(clearSnapshots);

  it('ownerFromUser reads tenant (tenant_id, tenantId or slug) and user id', () => {
    expect(ownerFromUser({ id: 1, slug: 'acme' })).toEqual(A);
    expect(ownerFromUser({ id: 1, tenant_id: 'acme' })).toEqual(A);
    expect(ownerFromUser(null)).toBeNull();
    expect(ownerFromUser({ slug: 'x' })).toBeNull();
  });

  it('sameOwner compares tenant and user', () => {
    expect(sameOwner(A, { ...A })).toBe(true);
    expect(sameOwner(A, B)).toBe(false);
  });

  it('stamps the owner under a key outside the snap: prefix', async () => {
    await ensureSnapshotOwner(A);
    expect(await readSnapshotOwner()).toEqual(A);
    expect(await kvGet('snap-owner')).toEqual(A);
  });

  it('keeps snapshots when the owner is unchanged', async () => {
    await ensureSnapshotOwner(A);
    await kvSet('snap:x', { data: 1 });
    await ensureSnapshotOwner(A);
    expect(await kvGet('snap:x')).toEqual({ data: 1 });
  });

  it('clears snapshots first when a different user takes over', async () => {
    await ensureSnapshotOwner(A);
    await kvSet('snap:x', { data: 1 });
    await ensureSnapshotOwner(B);
    expect(await kvGet('snap:x')).toBeUndefined();
    expect(await readSnapshotOwner()).toEqual(B);
  });

  it('clearSnapshots also resets the owner stamp', async () => {
    await ensureSnapshotOwner(A);
    await clearSnapshots();
    expect(await readSnapshotOwner()).toBeUndefined();
  });

  it('does nothing without an owner', async () => {
    await ensureSnapshotOwner(null);
    expect(await readSnapshotOwner()).toBeUndefined();
  });

  it('treats a missing stamp with existing snap: keys as foreign and clears them', async () => {
    await kvSet('snap:legacy', { data: 1 });
    await ensureSnapshotOwner(A);
    expect(await kvGet('snap:legacy')).toBeUndefined();
    expect(await readSnapshotOwner()).toEqual(A);
  });

  it('keeps temp folio snapshots when it clears a legacy unstamped store', async () => {
    await kvSet('snap:despacho:folio:offline-f-3', { data: 1 });
    await ensureSnapshotOwner(A);
    expect(await kvGet('snap:despacho:folio:offline-f-3')).toEqual({ data: 1 });
  });

  it('bootSnapshotOwner stamps from the persisted user', async () => {
    await bootSnapshotOwner({ id: 1, slug: 'acme', tenant_id: 'uuid-x' });
    expect(await readSnapshotOwner()).toEqual(A);
    await bootSnapshotOwner(null);
  });
});
