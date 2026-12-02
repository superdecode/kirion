import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.stubGlobal('navigator', { onLine: true });
const memory = new Map();
vi.stubGlobal('localStorage', {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
});

vi.mock('../services/api', () => ({ default: { get: vi.fn() } }));
vi.mock('../../modules/WmsHub/services/googleSheetsService', () => ({
  getInventoryList: vi.fn(),
  getOutboundList: vi.fn(),
  getOutboundDetail: vi.fn(),
  findOrderByBarcode: vi.fn(),
  findAllOrdersByBarcode: vi.fn(),
  getOutboundBatchByDate: vi.fn(),
}));

const { useOfflineStore } = await import('../stores/offlineStore');
const { default: api } = await import('../services/api');
const sheets = await import('../../modules/WmsHub/services/googleSheetsService');
const inventario = await import('../../modules/Inventario/services/inventarioService');
const recepcion = await import('../../modules/Recepcion/services/validationData');
const despacho = await import('../../modules/Despacho/services/despachoService');

const timeout = () => Object.assign(new Error('timeout of 15000ms exceeded'), { code: 'ECONNABORTED' });

// Each case: live data that changes while scanning, or that decides how a box is saved.
const CASES = [
  ['inventario stock', () => inventario.getBoxStock(),
    () => sheets.getInventoryList.mockResolvedValueOnce({ v: 1 }),
    () => sheets.getInventoryList.mockRejectedValueOnce(timeout())],
  ...[
    ['recepcion lines', () => recepcion.fetchValidationLines('7', 10)],
    ['recepcion events', () => recepcion.fetchValidationEvents('7', 10)],
    ['recepcion summary', () => recepcion.fetchValidationSummary('7')],
    ['despacho folio', () => despacho.getFolio(5)],
    ['despacho folio scans', () => despacho.getFolioScans(5)],
  ].map(([name, read]) => [name, read,
    () => api.get.mockResolvedValueOnce({ data: { v: 1 } }),
    () => api.get.mockRejectedValueOnce(timeout())]),
];

describe.each(CASES)('%s', (_name, read, succeed, fail) => {
  beforeEach(() => {
    // Manual offline no longer refreshes in the background, so a queued rejection
    // the previous case did not consume must not leak into this one.
    api.get.mockReset();
    Object.values(sheets).forEach((fn) => fn.mockReset?.());
    useOfflineStore.getState().disableManualOffline();
  });

  it('fails while online instead of replacing live data with the saved copy', async () => {
    succeed();
    await read();
    fail();
    await expect(read()).rejects.toThrow('timeout');
  });

  it('serves the saved copy once the app is offline', async () => {
    succeed();
    const saved = await read();
    useOfflineStore.getState().enableManualOffline();
    fail();
    await expect(read()).resolves.toEqual(saved);
  });
});
