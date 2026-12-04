import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import { kvGet, kvSet, kvDel, kvKeys } from './kvStore.js';

describe('kvStore (IndexedDB)', () => {
  it('round-trips a structured clone, not the same reference', async () => {
    const value = { a: 1, nested: { b: [1, 2, 3] } };
    expect(await kvSet('rt:1', value)).toBe(true);
    const out = await kvGet('rt:1');
    expect(out).toEqual(value);
    expect(out).not.toBe(value);
  });

  it('returns undefined for a missing key', async () => {
    expect(await kvGet('missing')).toBeUndefined();
  });

  it('kvDel removes a key', async () => {
    await kvSet('del:1', 'x');
    await kvDel('del:1');
    expect(await kvGet('del:1')).toBeUndefined();
  });

  it('kvKeys filters by prefix', async () => {
    await kvSet('a:1', 1);
    await kvSet('a:2', 2);
    await kvSet('b:1', 3);
    const keys = await kvKeys('a:');
    expect(keys.sort()).toEqual(['a:1', 'a:2']);
    expect(await kvKeys()).toEqual(expect.arrayContaining(['a:1', 'b:1']));
  });
});

describe('kvStore (fallback without indexedDB)', () => {
  it('uses an in-memory map when indexedDB is undefined', async () => {
    const original = globalThis.indexedDB;
    delete globalThis.indexedDB;
    vi.resetModules();
    try {
      const mod = await import('./kvStore.js');
      const value = { z: 1 };
      expect(await mod.kvSet('fb:1', value)).toBe(false);
      const out = await mod.kvGet('fb:1');
      expect(out).toEqual(value);
      expect(out).not.toBe(value);
      expect(await mod.kvKeys('fb:')).toEqual(['fb:1']);
      await mod.kvDel('fb:1');
      expect(await mod.kvGet('fb:1')).toBeUndefined();
    } finally {
      globalThis.indexedDB = original;
    }
  });
});
