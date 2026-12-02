import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../services/api', () => ({ default: { get: vi.fn() } }));

beforeEach(() => vi.resetModules());
afterEach(() => vi.restoreAllMocks());

describe('forced downloads must be stored', () => {
  it('rejects a forceFresh read that could not be saved', async () => {
    vi.doMock('./kvStore.js', () => ({
      kvGet: vi.fn(), kvSet: vi.fn().mockRejectedValue(new Error('QuotaExceededError')),
    }));
    const { cachedGet } = await import('./cachedGet.js');
    await expect(cachedGet('k', async () => 1, { forceFresh: true })).rejects.toThrow('QuotaExceededError');
    await expect(cachedGet('k', async () => 1)).resolves.toBe(1);
    vi.doUnmock('./kvStore.js');
  });

  it('reports storage as persistent only when IndexedDB opens', async () => {
    const withDb = await import('./kvStore.js');
    expect(await withDb.isPersistentStorage()).toBe(true);
    vi.resetModules();
    const original = globalThis.indexedDB;
    delete globalThis.indexedDB;
    const withoutDb = await import('./kvStore.js');
    expect(await withoutDb.isPersistentStorage()).toBe(false);
    globalThis.indexedDB = original;
  });

  it('keeps surtido manual entry reasons for offline use', async () => {
    const { default: api } = await import('../services/api');
    const { getManualEntryReasons } = await import('../../modules/Surtido/services/surtidoService.js');
    api.get.mockResolvedValueOnce({ data: ['danada'] });
    await getManualEntryReasons();
    api.get.mockRejectedValueOnce(new Error('Network Error'));
    // react-query passes its own context object to a queryFn
    await expect(getManualEntryReasons({ queryKey: ['x'] })).resolves.toEqual(['danada']);
  });
});
