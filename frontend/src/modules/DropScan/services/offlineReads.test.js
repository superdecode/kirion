import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { kvSet, kvDel } from '../../../core/offline/kvStore.js';

const get = vi.fn();
vi.mock('../../../core/services/api', () => ({ default: { get: (...a) => get(...a) } }));

const networkError = () => Object.assign(new Error('Network Error'), { request: {} });
const serverError = () => Object.assign(new Error('boom'), { response: { status: 500 } });

describe('dropscanService config reads', () => {
  let ds;
  beforeEach(async () => {
    get.mockReset();
    await kvDel('snap:dropscan:canales');
    ds = await import('./dropscanService.js');
  });

  it('getCanales resolves from snapshot after a prior success then network failure', async () => {
    get.mockResolvedValueOnce({ data: [{ id: 1 }] });
    expect(await ds.getCanales()).toEqual([{ id: 1 }]);
    get.mockRejectedValueOnce(networkError());
    expect(await ds.getCanales()).toEqual([{ id: 1 }]);
  });

  it('does not fall back on server errors', async () => {
    get.mockResolvedValueOnce({ data: [{ id: 1 }] });
    await ds.getCanales();
    get.mockRejectedValueOnce(serverError());
    await expect(ds.getCanales()).rejects.toThrow('boom');
  });
});

describe('operadoresService reads', () => {
  let svc;
  beforeEach(async () => {
    get.mockReset();
    for (const k of ['dropscan:operadores', 'dropscan:operadores-activos']) await kvDel(`snap:${k}`);
    svc = await import('./operadoresService.js');
  });

  it('getOperadoresActivos falls back to the pin snapshot without exposing pin_hash', async () => {
    await kvSet('snap:dropscan:operadores', {
      data: { operadores: [{ id: 1, nombre: 'Ana', pin_hash: 'h' }, { id: 2, nombre: 'Off', pin_hash: 'h', activo: false }], generated_at: 'x' },
      fetchedAt: Date.now(),
    });
    get.mockRejectedValueOnce(networkError());
    const list = await svc.getOperadoresActivos();
    expect(list).toEqual([{ id: 1, nombre: 'Ana' }]);
  });

  it('getOperadoresActivos prefers its own cache and rethrows with no cache at all', async () => {
    get.mockRejectedValueOnce(networkError());
    await expect(svc.getOperadoresActivos()).rejects.toThrow('Network Error');
    get.mockResolvedValueOnce({ data: [{ id: 3, nombre: 'Cy' }] });
    await svc.getOperadoresActivos();
    get.mockRejectedValueOnce(networkError());
    expect(await svc.getOperadoresActivos()).toEqual([{ id: 3, nombre: 'Cy' }]);
  });

  it('getOperadoresSnapshot stores the full response', async () => {
    get.mockResolvedValueOnce({ data: { operadores: [], generated_at: 'x' } });
    expect(await svc.getOperadoresSnapshot()).toEqual({ operadores: [], generated_at: 'x' });
    expect(get).toHaveBeenCalledWith('/DropScan/operadores/offline-snapshot');
  });
});
