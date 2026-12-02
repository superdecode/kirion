import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const persistent = vi.hoisted(() => ({ value: true }));
vi.mock('./kvStore.js', async (orig) => ({
  ...(await orig()),
  isPersistentStorage: async () => persistent.value,
}));
vi.mock('../services/api', () => ({ default: { get: vi.fn(async () => ({ data: { folios: [] } })) } }));
vi.mock('../../modules/Surtido/services/surtidoService', () => ({
  getOutboundList: vi.fn(async () => ({})), getManualEntryReasons: vi.fn(async () => []), getOrderTracking: vi.fn(async () => ({})),
}));
vi.mock('../../modules/Inventario/services/inventarioService', () => ({ getBoxStock: vi.fn(), getInventarioUbicaciones: vi.fn() }));
vi.mock('../../modules/Recepcion/services/validationData', () => ({
  fetchValidationSummary: vi.fn(), fetchValidationLines: vi.fn(), fetchValidationEvents: vi.fn(), fetchNovedadTipos: vi.fn(),
}));

import api from '../services/api';
import { prepararTurno } from './prepararTurno.js';

describe('prepararTurno storage', () => {
  beforeEach(() => {
    persistent.value = true;
    api.get.mockClear();
  });

  it('fails with NO_PERSISTENT_STORAGE and downloads nothing when storage is memory-only', async () => {
    persistent.value = false;
    const res = await prepararTurno();
    expect(res.ok).toEqual([]);
    expect(res.failed).toEqual([{ step: 'turno:storage', error: 'NO_PERSISTENT_STORAGE' }]);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('asks the browser for persistent storage once, ignoring errors', async () => {
    const persist = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator', { onLine: true, storage: { persist } });
    await prepararTurno();
    await prepararTurno();
    expect(persist).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
