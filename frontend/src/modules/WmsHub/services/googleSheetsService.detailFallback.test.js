import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn() } }));
vi.mock('../../../core/offline/kvStore', () => ({
  kvGet: vi.fn(async () => undefined),
  kvSet: vi.fn(async () => {}),
}));

import api from '../../../core/services/api';
import { getOutboundDetail, invalidateUrlCache, resetOutboundPersistState, refreshSheet } from './googleSheetsService';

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

const ORDER_CSV = 'outbound_order_no,customize_code\nOBC1,BOX-A\nOBC1,BOX-B\n';

function network({ sheetUp, orderUp }) {
  api.get.mockImplementation(async (url) => {
    if (url === '/wmshub/sheets-urls') return { data: { data: { sheet_outbound_url: 'u' } } };
    if (url === '/wmshub/proxy/sheet') {
      if (!sheetUp) throw Object.assign(new Error('502'), { response: { status: 502 } });
      return { data: 'outbound_order_no,customize_code\nOTHER,X\n' };
    }
    if (url === '/wmshub/proxy/sheet/order') {
      if (!orderUp) throw Object.assign(new Error('502'), { response: { status: 502 } });
      return { data: ORDER_CSV };
    }
    throw new Error(`unexpected ${url}`);
  });
}

describe('getOutboundDetail when the full sheet cannot be loaded', () => {
  it('still answers from the server-side order lookup instead of failing', async () => {
    await refreshSheet('outbound').catch(() => {});
    network({ sheetUp: false, orderUp: true });
    const res = await getOutboundDetail('OBC1');
    expect(res.data).toBeTruthy();
    expect(res.data.outboundOrderNo).toBe('OBC1');
    expect(api.get.mock.calls.some(([u]) => u === '/wmshub/proxy/sheet/order')).toBe(true);
  });

  it('throws (never answers "order not found") when the sheet and the lookup both fail', async () => {
    network({ sheetUp: false, orderUp: false });
    await expect(getOutboundDetail('OBC1')).rejects.toBeTruthy();
  });
});
