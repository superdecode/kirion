import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { kvSet, kvGet } from './kvStore.js';
import { clearSnapshots, getSnapshotGeneration } from './clearSnapshots.js';
import { createSignatureMap } from './signatureRegistry.js';

describe('clearSnapshots', () => {
  it('removes snap: keys and leaves other keys', async () => {
    await kvSet('snap:a', { data: 1 });
    await kvSet('snap:b', { data: 2 });
    await kvSet('other', 3);
    await clearSnapshots();
    expect(await kvGet('snap:a')).toBeUndefined();
    expect(await kvGet('snap:b')).toBeUndefined();
    expect(await kvGet('other')).toBe(3);
  });

  it('keeps the temp folio snapshots (the only copy of a folio waiting for its create)', async () => {
    await kvSet('snap:despacho:folio:offline-f-12', { data: { id: 'offline-f-12' } });
    await kvSet('snap:despacho:folio:55', { data: { id: 55 } });
    await clearSnapshots();
    expect(await kvGet('snap:despacho:folio:offline-f-12')).toEqual({ data: { id: 'offline-f-12' } });
    expect(await kvGet('snap:despacho:folio:55')).toBeUndefined();
  });

  it('bumps the generation counter', async () => {
    const before = getSnapshotGeneration();
    await clearSnapshots();
    expect(getSnapshotGeneration()).toBe(before + 1);
  });

  it('resets the registered change signatures', async () => {
    const sigs = createSignatureMap();
    sigs.set('k', { sig: 'a', at: 1 });
    await clearSnapshots();
    expect(sigs.size).toBe(0);
  });
});
