import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cachedGet } from './cachedGet.js';

const networkError = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });

describe('cachedGet maxAgeMs', () => {
  afterEach(() => vi.useRealTimers());

  it('serves a snapshot younger than maxAgeMs', async () => {
    await cachedGet('age-fresh', async () => 'v');
    const out = await cachedGet('age-fresh', async () => { throw networkError(); }, { maxAgeMs: 60_000 });
    expect(out).toBe('v');
  });

  it('rethrows the network error when the snapshot is older than maxAgeMs', async () => {
    await cachedGet('age-old', async () => 'v');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120_000);
    await expect(cachedGet('age-old', async () => { throw networkError(); }, { maxAgeMs: 60_000 }))
      .rejects.toThrow('Network Error');
  });
});
