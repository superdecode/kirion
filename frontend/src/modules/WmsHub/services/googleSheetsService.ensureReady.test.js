import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn() } }));
vi.mock('../../../core/offline/kvStore', () => ({
  kvGet: vi.fn(async () => undefined),
  kvSet: vi.fn(async () => {}),
}));

import api from '../../../core/services/api';
import { ensureOutboundReady, isOutboundFullFresh, invalidateUrlCache, resetOutboundPersistState, refreshSheet } from './googleSheetsService';

const store = new Map();
beforeEach(async () => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  });
  invalidateUrlCache();
  resetOutboundPersistState();
  vi.resetAllMocks();
  api.get.mockImplementation(async (url) => {
    if (url === '/wmshub/sheets-urls') return { data: { data: { sheet_outbound_url: 'u' } } };
    throw Object.assign(new Error('502'), { response: { status: 502 } });
  });
  await refreshSheet('outbound').catch(() => {}); // clears the in-memory cache
  api.get.mockClear();
  invalidateUrlCache();
});

const noSleep = () => Promise.resolve();
const csv = 'outbound_order_no,customize_code\nOBC1,A\nOBC2,B\n';

function sheetReturns(...answers) {
  const queue = [...answers];
  api.get.mockImplementation(async (url) => {
    if (url === '/wmshub/sheets-urls') return { data: { data: { sheet_outbound_url: 'u' } } };
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next === 'fail') throw Object.assign(new Error('502'), { response: { status: 502 } });
    return { data: next };
  });
}
const sheetCalls = () => api.get.mock.calls.filter(([u]) => u === '/wmshub/proxy/sheet');

describe('ensureOutboundReady', () => {
  it('loads the complete sheet (no row limit) and then reports it fresh', async () => {
    sheetReturns(csv);
    const out = await ensureOutboundReady({ sleep: noSleep });
    expect(out.rows).toBe(2);
    expect(sheetCalls()[0][1].params.limit).toBeUndefined();
    expect(isOutboundFullFresh()).toBe(true);
  });

  it('does not download again while the full sheet is fresh', async () => {
    sheetReturns(csv);
    await ensureOutboundReady({ sleep: noSleep });
    await ensureOutboundReady({ sleep: noSleep });
    expect(sheetCalls()).toHaveLength(1);
  });

  it('retries a failed download and succeeds', async () => {
    sheetReturns('fail', 'fail', csv);
    const out = await ensureOutboundReady({ sleep: noSleep });
    expect(out.rows).toBe(2);
    expect(sheetCalls()).toHaveLength(3);
  });

  it('gives up with SHEET_NOT_READY once the deadline passes', async () => {
    sheetReturns('fail');
    let t = 0;
    const now = () => t;
    const sleep = async (ms) => { t += ms + 40_000; };
    await expect(ensureOutboundReady({ deadlineMs: 90_000, sleep, now })).rejects.toMatchObject({ code: 'SHEET_NOT_READY' });
    expect(isOutboundFullFresh()).toBe(false);
  });

  it('does not retry when the sheet is not configured', async () => {
    invalidateUrlCache();
    api.get.mockImplementation(async (url) => {
      if (url === '/wmshub/sheets-urls') return { data: { data: { sheet_outbound_url: null } } };
      throw new Error('unexpected');
    });
    await expect(ensureOutboundReady({ sleep: noSleep })).rejects.toMatchObject({ code: 'SHEET_NOT_READY' });
    expect(sheetCalls()).toHaveLength(0);
  });
});
