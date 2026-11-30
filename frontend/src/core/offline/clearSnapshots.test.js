import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { kvSet, kvGet } from './kvStore.js';
import { clearSnapshots } from './clearSnapshots.js';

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
});
