import bcrypt from 'bcryptjs';
import { kvGet, kvSet } from '../../../core/offline/kvStore.js';
import { readSnapshot } from '../../../core/offline/cachedGet.js';

const SNAPSHOT_KEY = 'dropscan:operadores';
const LOCKOUTS_KEY = 'dropscan:lockouts';
const MAX_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 5;
const LOCKOUT_MS = LOCKOUT_MINUTES * 60 * 1000;
const PIN_PATTERN = /^\d{4}$/;

/** @returns {Promise<Record<string, {attempts:number,lastAttempt:number}>>} */
async function readLockouts() {
  try {
    const stored = await kvGet(LOCKOUTS_KEY);
    return stored && typeof stored === 'object' ? stored : {};
  } catch {
    return {};
  }
}

/** @param {Record<string, unknown>} lockouts */
async function writeLockouts(lockouts) {
  try {
    await kvSet(LOCKOUTS_KEY, lockouts);
  } catch {
    // Persistence failure must not block verification.
  }
}

/** @param {Record<string, unknown>} lockouts @param {string} key */
function withoutKey(lockouts, key) {
  const { [key]: _removed, ...rest } = lockouts;
  return rest;
}

/**
 * Verify an operator PIN against the cached snapshot (no network).
 * Error codes mirror POST /DropScan/operadores/validar-pin.
 * @param {number} operadorId
 * @param {string} pin
 */
export async function verifyPinOffline(operadorId, pin) {
  const key = String(operadorId);
  const lockouts = await readLockouts();
  const entry = lockouts[key];

  let active = lockouts;
  if (entry && entry.attempts >= MAX_ATTEMPTS) {
    if (Date.now() - entry.lastAttempt < LOCKOUT_MS) {
      return { ok: false, error: 'BLOQUEADO', lockout_minutes: LOCKOUT_MINUTES };
    }
    active = withoutKey(lockouts, key);
    await writeLockouts(active);
  }

  const snapshot = await readSnapshot(SNAPSHOT_KEY);
  const operadores = Array.isArray(snapshot?.operadores) ? snapshot.operadores : [];
  const operador = operadores.find((o) => o.id === operadorId);
  if (!operador || !operador.pin_hash) return { ok: false, error: 'SIN_SNAPSHOT' };
  if (operador.activo === false) return { ok: false, error: 'INACTIVO' };

  const pinOk = typeof pin === 'string' && PIN_PATTERN.test(pin);
  if (!pinOk) {
    return { ok: false, error: 'PIN_INCORRECTO', intentos_restantes: MAX_ATTEMPTS - (active[key]?.attempts ?? 0) };
  }

  const match = await bcrypt.compare(pin, operador.pin_hash);
  if (match) {
    if (active[key]) await writeLockouts(withoutKey(active, key));
    return { ok: true, operador: { id: operador.id, nombre: operador.nombre } };
  }

  const attempts = (active[key]?.attempts ?? 0) + 1;
  await writeLockouts({ ...active, [key]: { attempts, lastAttempt: Date.now() } });
  if (attempts >= MAX_ATTEMPTS) {
    return { ok: false, error: 'BLOQUEADO', lockout_minutes: LOCKOUT_MINUTES };
  }
  return { ok: false, error: 'PIN_INCORRECTO', intentos_restantes: MAX_ATTEMPTS - attempts };
}
