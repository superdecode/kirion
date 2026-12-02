import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../services/api', () => ({ default: { get: vi.fn() } }));
vi.mock('../../modules/Surtido/services/surtidoService', () => ({
  getOutboundList: vi.fn(),
  getManualEntryReasons: vi.fn(),
  getOrderTracking: vi.fn(),
}));
vi.mock('../../modules/Inventario/services/inventarioService', () => ({
  getBoxStock: vi.fn(),
  getInventarioUbicaciones: vi.fn(),
}));
vi.mock('../../modules/Recepcion/services/validationData', () => ({
  fetchValidationSummary: vi.fn(),
  fetchValidationLines: vi.fn(),
  fetchValidationEvents: vi.fn(),
  fetchNovedadTipos: vi.fn(),
}));

import api from '../services/api';
import * as surtido from '../../modules/Surtido/services/surtidoService';
import * as inventario from '../../modules/Inventario/services/inventarioService';
import * as recepcion from '../../modules/Recepcion/services/validationData';
import { prepararTurno, prepararModulo, getTurnoStatus } from './prepararTurno.js';
import { readSnapshot } from './cachedGet.js';
import { kvSet, kvDel } from './kvStore.js';

const HOUR = 3600 * 1000;

function mockApi(overrides = {}) {
  api.get.mockImplementation(async (url) => {
    if (overrides[url]) return overrides[url]();
    if (url === '/despacho/folios') {
      return { data: { folios: [
        { id: 1, estado: 'borrador' },
        { id: 2, estado: 'en_proceso' },
        { id: 3, estado: 'cerrado' },
      ] } };
    }
    return { data: { url } };
  });
}

beforeEach(async () => {
  await kvDel('snap:turno-meta');
  await kvDel('snap:turno-last-attempt');
  vi.resetAllMocks();
  mockApi();
  surtido.getOutboundList.mockResolvedValue({ success: true });
  surtido.getManualEntryReasons.mockResolvedValue([]);
  surtido.getOrderTracking.mockResolvedValue({ data: [] });
});

afterEach(() => vi.useRealTimers());

describe('prepararTurno', () => {
  it('lists every step as ok when all succeed and stores snapshots', async () => {
    const steps = [];
    const res = await prepararTurno((s) => steps.push(s));
    expect(res.failed).toEqual([]);
    expect(res.ok).toEqual(expect.arrayContaining([
      'dropscan:operadores', 'dropscan:empresas', 'dropscan:canales', 'dropscan:parametros',
      'surtido:outbound', 'surtido:razones', 'surtido:tracking',
      'despacho:conductores', 'despacho:unidades', 'despacho:folios',
    ]));
    expect(steps.length).toBe(res.ok.length);
    expect(await readSnapshot('despacho:folio:1')).toEqual({ url: '/despacho/folios/1' });
    expect(await readSnapshot('despacho:folio:2')).toBeDefined();
    expect(await readSnapshot('despacho:folio:3')).toBeUndefined();
    expect(await readSnapshot('turno-meta')).toMatchObject({ fetchedAt: res.fetchedAt, failed: [] });
  });

  it('records a rejecting step in failed and continues with the others', async () => {
    mockApi({ '/DropScan/config/canales': async () => { throw new Error('boom'); } });
    surtido.getManualEntryReasons.mockRejectedValue(new Error('down'));
    const res = await prepararTurno();
    expect(res.failed).toEqual([
      { step: 'dropscan:canales', error: 'boom' },
      { step: 'surtido:razones', error: 'down' },
    ]);
    expect(res.ok).toContain('dropscan:empresas');
    expect(res.ok).toContain('despacho:folios');
  });

  it('does not satisfy a failing network step from an old snapshot', async () => {
    await kvSet('snap:dropscan:empresas', { data: ['old'], fetchedAt: 1 });
    mockApi({ '/DropScan/config/empresas': async () => { throw new Error('Network Error'); } });
    const res = await prepararTurno();
    expect(res.failed.map((f) => f.step)).toContain('dropscan:empresas');
  });

  it('fails the tracking step when the service served its offline fallback', async () => {
    surtido.getOrderTracking.mockResolvedValue({ data: [], offline: true });
    const res = await prepararTurno();
    expect(res.failed.map((f) => f.step)).toEqual(['surtido:tracking']);
  });

  it('keeps going when one folio detail fails', async () => {
    mockApi({ '/despacho/folios/2': async () => { throw new Error('x'); } });
    const res = await prepararTurno();
    expect(res.failed.map((f) => f.step)).toEqual(['despacho:folio:2']);
    expect(res.ok).toContain('despacho:folio:1');
  });
});

describe('prepararTurno meta on failure', () => {
  it('keeps the previous good meta when a run has failures', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const good = await prepararTurno();
    vi.setSystemTime(good.fetchedAt + HOUR);
    surtido.getManualEntryReasons.mockRejectedValue(new Error('down'));
    const bad = await prepararTurno();
    expect(bad.failed.length).toBe(1);
    expect(await getTurnoStatus()).toEqual({ fetchedAt: good.fetchedAt, stale: false });
    expect(await readSnapshot('turno-last-attempt')).toMatchObject({ attemptedAt: bad.fetchedAt });
  });

  it('stays never-prepared when the first run fails entirely', async () => {
    api.get.mockRejectedValue(new Error('x'));
    surtido.getOutboundList.mockRejectedValue(new Error('x'));
    surtido.getManualEntryReasons.mockRejectedValue(new Error('x'));
    surtido.getOrderTracking.mockRejectedValue(new Error('x'));
    const res = await prepararTurno();
    expect(res.ok).toEqual([]);
    expect(await getTurnoStatus()).toEqual({ fetchedAt: null, stale: true });
  });
});

describe('getTurnoStatus', () => {
  it('is stale when never prepared', async () => {
    expect(await getTurnoStatus()).toEqual({ fetchedAt: null, stale: true });
  });

  it('flips to stale after 24h', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { fetchedAt } = await prepararTurno();
    vi.setSystemTime(fetchedAt + 24 * HOUR);
    expect((await getTurnoStatus()).stale).toBe(false);
    vi.setSystemTime(fetchedAt + 24 * HOUR + 1);
    expect(await getTurnoStatus()).toEqual({ fetchedAt, stale: true });
  });
});

describe('prepararModulo', () => {
  const order = { order: { id: 7, validation_config: { mode: 'ubicacion' } }, lines_meta: { total_all: 12 } };

  it('downloads only the data of the requested module and leaves the shift meta alone', async () => {
    const res = await prepararModulo('despacho');
    expect(res.failed).toEqual([]);
    expect(res.ok.every((s) => s.startsWith('despacho:'))).toBe(true);
    expect(surtido.getManualEntryReasons).not.toHaveBeenCalled();
    expect(await getTurnoStatus()).toEqual({ fetchedAt: null, stale: true });
  });

  it('downloads the scans of every open despacho folio', async () => {
    await prepararModulo('despacho');
    expect(await readSnapshot('despacho:folio-scans:1')).toEqual({ url: '/despacho/folios/1/scans' });
    expect(await readSnapshot('despacho:folio-scans:3')).toBeUndefined();
  });

  it('forces a fresh download of inventory stock and locations', async () => {
    const res = await prepararModulo('inventario');
    expect(res.failed).toEqual([]);
    expect(inventario.getBoxStock).toHaveBeenCalledWith({ forceFresh: true });
    expect(inventario.getInventarioUbicaciones).toHaveBeenCalledWith({ forceFresh: true });
  });

  it('downloads every open recepcion order', async () => {
    recepcion.fetchValidationSummary.mockResolvedValue(order);
    const res = await prepararModulo('recepcion', { orderIds: ['7'] });
    expect(res.failed).toEqual([]);
    expect(recepcion.fetchValidationLines).toHaveBeenCalledWith('7', 12, { forceFresh: true });
    expect(recepcion.fetchValidationEvents).toHaveBeenCalledWith('7', 12, { forceFresh: true });
    expect(recepcion.fetchNovedadTipos).toHaveBeenCalledWith({ forceFresh: true });
  });

  it('fails recepcion when no order is open', async () => {
    const res = await prepararModulo('recepcion', { orderIds: [] });
    expect(res.failed).toEqual([{ step: 'recepcion:orden', error: 'NO_OPEN_ORDER' }]);
    expect(res.ok).toEqual([]);
  });

  it('fails a recepcion order whose validation mode was never chosen', async () => {
    recepcion.fetchValidationSummary.mockResolvedValue({ order: { id: 7 }, lines_meta: { total_all: 1 } });
    const res = await prepararModulo('recepcion', { orderIds: ['7'] });
    expect(res.failed).toEqual([{ step: 'recepcion:order:7', error: 'NO_VALIDATION_MODE' }]);
  });

  it('rejects an unsupported module', async () => {
    await expect(prepararModulo('devoluciones')).rejects.toThrow('devoluciones');
  });
});
