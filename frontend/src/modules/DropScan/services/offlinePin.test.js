import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { kvSet, kvDel } from '../../../core/offline/kvStore.js';

const SNAP_KEY = 'snap:dropscan:operadores';
const LOCK_KEY = 'dropscan:lockouts';

let verifyPinOffline;

async function seed(operadores) {
  await kvSet(SNAP_KEY, { data: { operadores, generated_at: 'x' }, fetchedAt: Date.now() });
}

describe('verifyPinOffline', () => {
  beforeEach(async () => {
    vi.resetModules();
    await kvDel(SNAP_KEY);
    await kvDel(LOCK_KEY);
    ({ verifyPinOffline } = await import('./offlinePin.js'));
    await seed([
      { id: 1, nombre: 'Ana', pin_hash: bcrypt.hashSync('4821', 4) },
      { id: 2, nombre: 'Beto', pin_hash: bcrypt.hashSync('7390', 4) },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts the correct PIN', async () => {
    const r = await verifyPinOffline(1, '4821');
    expect(r).toEqual({ ok: true, operador: { id: 1, nombre: 'Ana' } });
  });

  it('wrong PIN decrements intentos_restantes', async () => {
    const a = await verifyPinOffline(1, '0001');
    expect(a).toEqual({ ok: false, error: 'PIN_INCORRECTO', intentos_restantes: 4 });
    const b = await verifyPinOffline(1, '0002');
    expect(b.intentos_restantes).toBe(3);
  });

  it('fifth wrong PIN returns BLOQUEADO and stays locked', async () => {
    for (let i = 0; i < 4; i += 1) await verifyPinOffline(1, '0001');
    const fifth = await verifyPinOffline(1, '0001');
    expect(fifth).toEqual({ ok: false, error: 'BLOQUEADO', lockout_minutes: 5 });
    const correct = await verifyPinOffline(1, '4821');
    expect(correct.error).toBe('BLOQUEADO');
  });

  it('lock persists after module reset', async () => {
    for (let i = 0; i < 5; i += 1) await verifyPinOffline(1, '0001');
    vi.resetModules();
    const fresh = await import('./offlinePin.js');
    const r = await fresh.verifyPinOffline(1, '4821');
    expect(r.error).toBe('BLOQUEADO');
  });

  it('lock expires after 5 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 5; i += 1) await verifyPinOffline(1, '0001');
    vi.setSystemTime(Date.now() + 5 * 60 * 1000 + 1000);
    const r = await verifyPinOffline(1, '4821');
    expect(r.ok).toBe(true);
  });

  it('lock is per operator', async () => {
    for (let i = 0; i < 5; i += 1) await verifyPinOffline(1, '0001');
    const r = await verifyPinOffline(2, '7390');
    expect(r.ok).toBe(true);
  });

  it('unknown id returns SIN_SNAPSHOT', async () => {
    expect(await verifyPinOffline(99, '4821')).toEqual({ ok: false, error: 'SIN_SNAPSHOT' });
  });

  it('missing snapshot returns SIN_SNAPSHOT', async () => {
    await kvDel(SNAP_KEY);
    expect((await verifyPinOffline(1, '4821')).error).toBe('SIN_SNAPSHOT');
  });

  it('inactive operator returns INACTIVO', async () => {
    await seed([{ id: 3, nombre: 'Cy', pin_hash: bcrypt.hashSync('1357', 4), activo: false }]);
    expect((await verifyPinOffline(3, '1357')).error).toBe('INACTIVO');
  });

  it('success resets the counter', async () => {
    await verifyPinOffline(1, '0001');
    await verifyPinOffline(1, '0001');
    await verifyPinOffline(1, '4821');
    const r = await verifyPinOffline(1, '0001');
    expect(r.intentos_restantes).toBe(4);
  });

  it('rejects non 4-digit PIN as PIN_INCORRECTO without counting', async () => {
    const r = await verifyPinOffline(1, 'abc');
    expect(r.error).toBe('PIN_INCORRECTO');
    const next = await verifyPinOffline(1, '0001');
    expect(next.intentos_restantes).toBe(4);
  });
});
