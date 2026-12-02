import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cachedGet, writeSnapshot, readSnapshot, setOfflineModeProbe } from './cachedGet.js';

const tick = () => new Promise((r) => setTimeout(r, 10));

describe('cachedGet in offline mode', () => {
  afterEach(() => setOfflineModeProbe(() => false));

  it('returns the snapshot immediately and refreshes in the background', async () => {
    await writeSnapshot('om:1', { v: 'old' });
    setOfflineModeProbe(() => true);
    let release;
    const fetcher = vi.fn(() => new Promise((res) => { release = res; }));
    const out = await cachedGet('om:1', fetcher, { canFallback: () => true });
    expect(out).toEqual({ v: 'old' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    release({ v: 'new' });
    await tick();
    expect(await readSnapshot('om:1')).toEqual({ v: 'new' });
  });

  it('a failing background refresh never throws', async () => {
    await writeSnapshot('om:2', 'snap');
    setOfflineModeProbe(() => true);
    const out = await cachedGet('om:2', async () => { throw new Error('Network Error'); });
    expect(out).toBe('snap');
    await tick();
  });

  it('without a snapshot it falls through to the network', async () => {
    setOfflineModeProbe(() => true);
    expect(await cachedGet('om:3', async () => 'live')).toBe('live');
  });

  it('respects canFallback false, forceFresh and maxAge in offline mode', async () => {
    await writeSnapshot('om:4', 'snap');
    setOfflineModeProbe(() => true);
    expect(await cachedGet('om:4', async () => 'live', { canFallback: () => false })).toBe('live');
    expect(await cachedGet('om:4', async () => 'live', { forceFresh: true })).toBe('live');
    expect(await cachedGet('om:4', async () => 'live', { maxAgeMs: -1 })).toBe('live');
  });

  it('online behaviour is unchanged: network first', async () => {
    await writeSnapshot('om:5', 'snap');
    setOfflineModeProbe(() => false);
    expect(await cachedGet('om:5', async () => 'live')).toBe('live');
  });
});
