import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cachedGet, writeSnapshot, readSnapshot, setOfflineModeProbe, setManualOfflineProbe } from './cachedGet.js';
import { clearSnapshots } from './clearSnapshots.js';

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  setOfflineModeProbe(() => false);
  setManualOfflineProbe(() => false);
});

describe('write generation guard (M2)', () => {
  it('an awaited write that started before clearSnapshots does not recreate data', async () => {
    let release;
    const fetcher = () => new Promise((res) => { release = res; });
    const pending = cachedGet('gen:1', fetcher);
    await clearSnapshots();
    release('old-user-data');
    expect(await pending).toBe('old-user-data');
    expect(await readSnapshot('gen:1')).toBeUndefined();
  });

  it('a background write queued before the clear is skipped too', async () => {
    let release;
    const fetcher = () => new Promise((res) => { release = res; });
    const pending = cachedGet('gen:2', fetcher, { writeInBackground: true });
    await clearSnapshots();
    release('x');
    await pending;
    await tick();
    expect(await readSnapshot('gen:2')).toBeUndefined();
  });

  it('a background refresh started before the clear does not write', async () => {
    await writeSnapshot('gen:3', 'snap');
    setOfflineModeProbe(() => true);
    let release;
    const fetcher = vi.fn(() => new Promise((res) => { release = res; }));
    await cachedGet('gen:3', fetcher);
    await clearSnapshots();
    release('late');
    await tick();
    expect(await readSnapshot('gen:3')).toBeUndefined();
  });

  it('reads started after the clear write normally', async () => {
    await clearSnapshots();
    await cachedGet('gen:4', async () => 'fresh');
    expect(await readSnapshot('gen:4')).toBe('fresh');
  });
});

describe('manual offline (L6)', () => {
  it('serves the snapshot without any background refresh', async () => {
    await writeSnapshot('man:1', 'snap');
    setOfflineModeProbe(() => true);
    setManualOfflineProbe(() => true);
    const fetcher = vi.fn(async () => 'live');
    expect(await cachedGet('man:1', fetcher)).toBe('snap');
    await tick();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('automatic offline still refreshes in the background', async () => {
    await writeSnapshot('man:2', 'snap');
    setOfflineModeProbe(() => true);
    const fetcher = vi.fn(async () => 'live');
    await cachedGet('man:2', fetcher);
    await tick();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('onWritten (L4)', () => {
  it('is called after a successful write and not when the write fails', async () => {
    const onWritten = vi.fn();
    await cachedGet('ow:1', async () => 1, { onWritten });
    expect(onWritten).toHaveBeenCalledWith(1);
  });

  it('is not called when the write was skipped by shouldWrite', async () => {
    const onWritten = vi.fn();
    await cachedGet('ow:2', async () => 1, { shouldWrite: () => false, onWritten });
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('is called for background writes only after they finish', async () => {
    const order = [];
    await cachedGet('ow:3', async () => 5, { writeInBackground: true, onWritten: () => order.push('written') });
    await tick();
    expect(order).toEqual(['written']);
  });

  it('is not called when the generation changed before the write', async () => {
    let release;
    const onWritten = vi.fn();
    const pending = cachedGet('ow:4', () => new Promise((res) => { release = res; }), { onWritten });
    await clearSnapshots();
    release(1);
    await pending;
    expect(onWritten).not.toHaveBeenCalled();
  });
});
