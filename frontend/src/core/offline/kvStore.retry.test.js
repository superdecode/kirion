import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';

describe('kvStore openDb retry', () => {
  it('a transient failed open does not stick for the page lifetime', async () => {
    const real = globalThis.indexedDB;
    let calls = 0;
    globalThis.indexedDB = {
      open: (...args) => {
        calls += 1;
        if (calls === 1) {
          const req = {};
          setTimeout(() => req.onerror && req.onerror(), 0);
          return req;
        }
        return real.open(...args);
      },
    };
    vi.resetModules();
    try {
      const mod = await import('./kvStore.js');
      expect(await mod.isPersistentStorage()).toBe(false);
      expect(await mod.isPersistentStorage()).toBe(true);
      await mod.kvSet('retry:1', 5);
      expect(await mod.kvGet('retry:1')).toBe(5);
    } finally {
      globalThis.indexedDB = real;
    }
  });
});

describe('kvStore memory fallback flush (L3)', () => {
  it('writes made while IndexedDB was unavailable are flushed into it after a successful open', async () => {
    const real = globalThis.indexedDB;
    let calls = 0;
    globalThis.indexedDB = {
      open: (...args) => {
        calls += 1;
        if (calls === 1) {
          const req = {};
          setTimeout(() => req.onerror && req.onerror(), 0);
          return req;
        }
        return real.open(...args);
      },
    };
    vi.resetModules();
    try {
      const mod = await import('./kvStore.js');
      await mod.kvSet('flush:1', { a: 1 }); // first open fails: lands in memory
      expect(await mod.isPersistentStorage()).toBe(true); // second open succeeds
      expect(await mod.kvGet('flush:1')).toEqual({ a: 1 });
      // Prove it is in IndexedDB, not only in memory: read with a fresh module instance.
      vi.resetModules();
      globalThis.indexedDB = real;
      const fresh = await import('./kvStore.js');
      expect(await fresh.kvGet('flush:1')).toEqual({ a: 1 });
    } finally {
      globalThis.indexedDB = real;
    }
  });
});
