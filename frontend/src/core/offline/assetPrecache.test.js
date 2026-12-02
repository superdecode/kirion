import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildPrecacheMessage } from './assetPrecache.js';

const ORIGIN = 'https://app.kirion.test';

describe('buildPrecacheMessage (page side)', () => {
  it('keeps only same-origin /assets/ urls from resources and tags, deduped, without query or hash', () => {
    const msg = buildPrecacheMessage({
      resources: [
        `${ORIGIN}/assets/index-abc.js`,
        `${ORIGIN}/assets/index-abc.js?x=1`,
        `${ORIGIN}/api/auth/me`,
        'https://cdn.other.com/assets/evil.js',
        `${ORIGIN}/logo.png`,
      ],
      tags: [`${ORIGIN}/assets/index-def.css`, `${ORIGIN}/assets/index-abc.js#h`, '', null],
      origin: ORIGIN,
    });
    expect(msg).toEqual({
      type: 'PRECACHE_ASSETS',
      urls: ['/assets/index-abc.js', '/assets/index-def.css'],
    });
  });

  it('returns null when nothing qualifies', () => {
    expect(buildPrecacheMessage({ resources: [`${ORIGIN}/x`], tags: [], origin: ORIGIN })).toBeNull();
  });
});

function loadSwModule() {
  const mod = { exports: {} };
  new Function('module', 'self', readFileSync(new URL('../../../public/sw-precache.js', import.meta.url), 'utf8'))(mod, {});
  return mod.exports;
}

describe('sw-precache (service worker side)', () => {
  const { sanitizeAssetUrls, precacheAssets } = loadSwModule();

  it('sanitizeAssetUrls rejects non-asset, cross-origin and non-string entries', () => {
    expect(sanitizeAssetUrls(['/assets/a.js', '/api/x', 'https://evil.com/assets/b.js', 5, '/assets/a.js', '/assets/../secret'], ORIGIN))
      .toEqual(['/assets/a.js']);
    expect(sanitizeAssetUrls('nope', ORIGIN)).toEqual([]);
  });

  it('precacheAssets stores missing ok responses and skips cached ones', async () => {
    const stored = new Map([['/assets/old.js', 'x']]);
    const cache = {
      match: async (u) => stored.get(u),
      put: async (u, r) => { stored.set(u, r); },
    };
    const caches = { open: async () => cache };
    const fetchImpl = vi.fn(async (u) => (u === '/assets/bad.js'
      ? { ok: false, clone() { return this; } }
      : { ok: true, clone() { return this; } }));
    const res = await precacheAssets(caches, 'kirion-v22', ['/assets/old.js', '/assets/new.js', '/assets/bad.js'], ORIGIN, fetchImpl);
    expect(res).toEqual({ cached: 1, skipped: 1, failed: 1 });
    expect(stored.has('/assets/new.js')).toBe(true);
    expect(stored.has('/assets/bad.js')).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('precacheAssets never throws when fetch rejects', async () => {
    const caches = { open: async () => ({ match: async () => undefined, put: async () => {} }) };
    const res = await precacheAssets(caches, 'c', ['/assets/z.js'], ORIGIN, async () => { throw new Error('offline'); });
    expect(res).toEqual({ cached: 0, skipped: 0, failed: 1 });
  });

  it('cleanResponse rebuilds a response that is not flagged as redirected', async () => {
    const { cleanResponse } = loadSwModule();
    const original = new Response('<html>shell</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(original, 'redirected', { value: true });
    const clean = await cleanResponse(original);
    expect(clean.redirected).toBe(false);
    expect(clean.status).toBe(200);
    expect(clean.headers.get('content-type')).toBe('text/html');
    expect(await clean.text()).toBe('<html>shell</html>');
  });

  it('trimAssetCache evicts the oldest /assets/ entries beyond the cap and leaves others', async () => {
    const { trimAssetCache } = loadSwModule();
    const keys = ['/', '/logo.png', ...Array.from({ length: 6 }, (_, i) => `/assets/f${i}.js`)];
    const deleted = [];
    const cache = {
      keys: async () => keys.map((k) => ({ url: `${ORIGIN}${k}` })),
      delete: async (req) => { deleted.push(new URL(req.url).pathname); return true; },
    };
    const res = await trimAssetCache({ open: async () => cache }, 'c', 4);
    expect(deleted).toEqual(['/assets/f0.js', '/assets/f1.js']);
    expect(res).toEqual({ evicted: 2 });
  });

  it('trimAssetCache does nothing under the cap and never throws', async () => {
    const { trimAssetCache } = loadSwModule();
    const res = await trimAssetCache({ open: async () => { throw new Error('x'); } }, 'c', 4);
    expect(res).toEqual({ evicted: 0 });
  });
});
