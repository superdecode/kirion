import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { cachedGet, getSnapshotMeta, readSnapshot, writeSnapshot } from './cachedGet.js';
import { kvGet } from './kvStore.js';

const networkError = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });

describe('cachedGet', () => {
  it('writes a snapshot on success and returns the data', async () => {
    const out = await cachedGet('ok', async () => ({ a: 1 }));
    expect(out).toEqual({ a: 1 });
    const snap = await kvGet('snap:ok');
    expect(snap.data).toEqual({ a: 1 });
    expect(typeof snap.fetchedAt).toBe('number');
  });

  it('returns cached data on network failure', async () => {
    await cachedGet('net', async () => [1, 2]);
    const out = await cachedGet('net', async () => { throw networkError(); });
    expect(out).toEqual([1, 2]);
  });

  it.each(['ERR_BACKEND_UNAVAILABLE', 'ERR_RATE_LIMITED', 'ECONNABORTED'])(
    'treats %s as a network failure',
    async (code) => {
      await cachedGet(`code:${code}`, async () => 'cached');
      const out = await cachedGet(`code:${code}`, async () => {
        throw Object.assign(new Error('x'), { code });
      });
      expect(out).toBe('cached');
    },
  );

  it('forceFresh rethrows network failure even with a cache and still writes on success', async () => {
    await cachedGet('ff', async () => 'old');
    await expect(
      cachedGet('ff', async () => { throw networkError(); }, { forceFresh: true }),
    ).rejects.toThrow('Network Error');
    expect(await readSnapshot('ff')).toBe('old');
    await cachedGet('ff', async () => 'new', { forceFresh: true });
    expect(await readSnapshot('ff')).toBe('new');
  });

  it('rethrows network failure when cache is empty', async () => {
    await expect(
      cachedGet('empty', async () => { throw networkError(); }),
    ).rejects.toThrow('Network Error');
  });

  it('rethrows server errors even with a cache', async () => {
    await cachedGet('srv', async () => 'cached');
    const err = Object.assign(new Error('Forbidden'), { response: { status: 403 } });
    await expect(cachedGet('srv', async () => { throw err; })).rejects.toBe(err);
  });

  it('falls back to the snapshot on 503 from an overloaded backend', async () => {
    await cachedGet('busy', async () => 'cached');
    const err = Object.assign(new Error('Unavailable'), { response: { status: 503 } });
    expect(await cachedGet('busy', async () => { throw err; })).toBe('cached');
  });

  it('getSnapshotMeta and readSnapshot expose the stored snapshot', async () => {
    expect(await getSnapshotMeta('meta')).toBeNull();
    expect(await readSnapshot('meta')).toBeUndefined();
    await cachedGet('meta', async () => ({ z: 1 }));
    const meta = await getSnapshotMeta('meta');
    expect(typeof meta.fetchedAt).toBe('number');
    expect(await readSnapshot('meta')).toEqual({ z: 1 });
  });

  it('writeSnapshot stores data that readSnapshot and the network fallback return', async () => {
    await writeSnapshot('local', { id: 'offline-f-1' });
    expect(await readSnapshot('local')).toEqual({ id: 'offline-f-1' });
    expect(typeof (await getSnapshotMeta('local')).fetchedAt).toBe('number');
    const out = await cachedGet('local', async () => { throw networkError(); });
    expect(out).toEqual({ id: 'offline-f-1' });
  });
});
