import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn() } }));

import api from '../../../core/services/api';
import { getOutboundList, invalidateUrlCache } from './googleSheetsService';

const store = new Map();
beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  });
  invalidateUrlCache();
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
