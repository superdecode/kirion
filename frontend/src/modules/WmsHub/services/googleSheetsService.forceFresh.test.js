import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn() } }));

vi.mock('../../../core/offline/kvStore', () => {
  const m = new Map();
  return {
    kvGet: vi.fn(async (k) => m.get(k)),
    kvSet: vi.fn(async (k, v) => { m.set(k, v); }),
    __m: m,
  };
});

import { kvSet, kvGet } from '../../../core/offline/kvStore';
import api from '../../../core/services/api';
import { getOutboundList, invalidateUrlCache, resetOutboundPersistState, refreshSheet, warmOutboundFull, reloadOutboundSheet } from './googleSheetsService';

const store = new Map();
beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  });
  invalidateUrlCache();
  resetOutboundPersistState();
  vi.resetAllMocks();
});

function mockNetwork({ up }) {
  api.get.mockImplementation(async (url, cfg) => {
    if (!up) throw Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
    if (url === '/wmshub/sheets-urls') return { data: { data: { sheet_outbound_url: 'u' } } };
    if (url === '/wmshub/proxy/sheet') return { data: 'obc,box\nOBC1,B1\nOBC2,B2\n', cfg };
    throw new Error(`unexpected ${url}`);
  });
}

describe('getOutboundList forceFresh', () => {
  it('persists rows to kvStore under the snap: prefix and drops the legacy localStorage key', async () => {
    store.set('kirion_wmshub_outbound_rows_v1', 'old');
    mockNetwork({ up: true });
    await getOutboundList({ forceFresh: true });
    const [key, value] = kvSet.mock.calls.at(-1);
    expect(key.startsWith('snap:')).toBe(true);
    expect(value.rows.length).toBe(3);
    expect(store.has('kirion_wmshub_outbound_rows_v1')).toBe(false);
  });

  it('throws NOT_STORED in strict mode when the persisted write fails', async () => {
    mockNetwork({ up: true });
    kvSet.mockRejectedValueOnce(new Error('QuotaExceededError'));
    await expect(getOutboundList({ forceFresh: true })).rejects.toThrow('NOT_STORED');
  });

  it('rejects instead of serving stale in-memory rows when the network is down', async () => {
    mockNetwork({ up: true });
    const first = await getOutboundList();
    expect(first.data.records.length).toBe(2);

    invalidateUrlCache();
    mockNetwork({ up: false });
    await expect(getOutboundList({ forceFresh: true })).rejects.toThrow('Network Error');
    // default behaviour keeps the stale fallback
    await expect(getOutboundList()).resolves.toBeDefined();
  });

  it('fetches the full dataset (no limit) and persists it on success', async () => {
    mockNetwork({ up: true });
    const res = await getOutboundList({ forceFresh: true });
    expect(res.data.partial).toBe(false);
    const sheetCall = api.get.mock.calls.find(([u]) => u === '/wmshub/proxy/sheet');
    expect(sheetCall[1].params.limit).toBeUndefined();
  });
});

describe('outbound rows persistence throttling', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('does not await the write when warming: a slow kvSet does not delay the notify', async () => {
    mockNetwork({ up: true });
    let release;
    kvSet.mockImplementation(() => new Promise((r) => { release = r; }));
    await Promise.race([
      warmOutboundFull(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('warm waited for kvSet')), 200)),
    ]);
    release?.();
  });

  it('skips repeated non-strict writes for an unchanged sheet', async () => {
    mockNetwork({ up: true });
    kvSet.mockResolvedValue(undefined);
    await refreshSheet('outbound');
    await flush();
    await refreshSheet('outbound');
    await refreshSheet('outbound');
    await flush();
    expect(kvSet).toHaveBeenCalledTimes(1);
  });

  it('does not rewrite within 10 minutes even if the sheet changed, but does after', async () => {
    kvSet.mockResolvedValue(undefined);
    vi.useFakeTimers();
    try {
      mockNetwork({ up: true });
      await refreshSheet('outbound');
      await vi.advanceTimersByTimeAsync(1);
      api.get.mockImplementation(async (url) => {
        if (url === '/wmshub/sheets-urls') return { data: { data: { sheet_outbound_url: 'u' } } };
        return { data: 'obc,box\nOBC1,B1\nOBC2,B2\nOBC3,B3\n' };
      });
      await refreshSheet('outbound');
      await vi.advanceTimersByTimeAsync(1);
      expect(kvSet).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
      await refreshSheet('outbound');
      await vi.advanceTimersByTimeAsync(1);
      expect(kvSet).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('always writes on a strict load even when the signature is unchanged', async () => {
    mockNetwork({ up: true });
    kvSet.mockResolvedValue(undefined);
    await getOutboundList({ forceFresh: true });
    await getOutboundList({ forceFresh: true });
    expect(kvSet).toHaveBeenCalledTimes(2);
  });
});

describe('outbound import lookup', () => {
  it('indexes one full read and returns exact matches without alias fallback', async () => {
    const { createOutboundImportLookup } = await import('./googleSheetsService');
    api.get.mockImplementation(async (url) => {
      if (url === '/wmshub/sheets-urls') return { data: { data: { sheet_outbound_url: 'u' } } };
      return { data: 'obc,customize_code,third_order_no\nOBC1,B1,T1\nOBC2,B2,T2\n' };
    });
    const lookup = await createOutboundImportLookup();
    expect(await lookup('OBC1')).toMatchObject({ success: true, partial: false, data: { outboundOrderNo: 'OBC1' } });
    expect(await lookup('T1')).toMatchObject({ success: true, partial: false, data: null });
    expect(api.get.mock.calls.filter(([url]) => url === '/wmshub/proxy/sheet')).toHaveLength(1);
  });

  it('rejects a failed refresh even when the complete sheet was previously loaded', async () => {
    const { createOutboundImportLookup } = await import('./googleSheetsService');
    mockNetwork({ up: true });
    await refreshSheet('outbound');
    mockNetwork({ up: false });
    await expect(createOutboundImportLookup()).rejects.toThrow('Network Error');
  });
});

describe('reloadOutboundSheet', () => {
  it('downloads again even with a fresh cache and fails loudly when the network is down', async () => {
    mockNetwork({ up: true });
    await reloadOutboundSheet();
    const before = api.get.mock.calls.filter(([u]) => u === '/wmshub/proxy/sheet').length;
    await reloadOutboundSheet();
    expect(api.get.mock.calls.filter(([u]) => u === '/wmshub/proxy/sheet').length).toBe(before + 1);
    mockNetwork({ up: false });
    await expect(reloadOutboundSheet()).rejects.toThrow('Network Error');
  });
});
