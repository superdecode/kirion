import api from '../services/api';
import { cachedGet, getSnapshotMeta } from './cachedGet.js';
import { kvSet } from './kvStore.js';
import {
  getOutboundList,
  getManualEntryReasons,
  getOrderTracking,
} from '../../modules/Surtido/services/surtidoService';

const TURNO_META_KEY = 'turno-meta';
const LAST_ATTEMPT_KEY = 'turno-last-attempt';
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const OPEN_FOLIO_STATES = ['borrador', 'en_proceso'];

/** Forced network fetch that rewrites the snapshot (no stale fallback). */
const fresh = (key, url) =>
  cachedGet(key, () => api.get(url).then((r) => r.data), { forceFresh: true });

const errorMessage = (e) => (e && e.message) || String(e);

async function foliosStep() {
  const data = await fresh('despacho:folios', '/despacho/folios');
  const open = (data?.folios || []).filter((f) => OPEN_FOLIO_STATES.includes(f.estado));
  return open.map((f) => ({
    name: `despacho:folio:${f.id}`,
    run: () => fresh(`despacho:folio:${f.id}`, `/despacho/folios/${f.id}`),
  }));
}

const STEPS = [
  ['dropscan:operadores', () => fresh('dropscan:operadores', '/DropScan/operadores/offline-snapshot')],
  ['dropscan:empresas', () => fresh('dropscan:empresas', '/DropScan/config/empresas')],
  ['dropscan:canales', () => fresh('dropscan:canales', '/DropScan/config/canales')],
  ['dropscan:parametros', () => fresh('dropscan:parametros', '/DropScan/config/parametros')],
  ['surtido:outbound', () => getOutboundList({ forceFresh: true })],
  ['surtido:razones', () => getManualEntryReasons()],
  ['surtido:tracking', async () => {
    const res = await getOrderTracking();
    if (res?.offline) throw new Error('offline fallback served');
  }],
  ['despacho:conductores', () => fresh('despacho:conductores', '/despacho/catalogs/conductores')],
  ['despacho:unidades', () => fresh('despacho:unidades', '/despacho/catalogs/unidades')],
];

/**
 * Downloads everything needed to work offline for a shift. Each step is
 * independent; failures are reported, never thrown. The returned fetchedAt is the
 * attempt time; `snap:turno-meta` only advances when every step succeeded.
 * @param {(step: string) => void} [onProgress]
 * @returns {Promise<{ ok: string[], failed: { step: string, error: string }[], fetchedAt: number }>}
 */
export async function prepararTurno(onProgress) {
  const ok = [];
  const failed = [];

  const run = async (name, fn) => {
    try {
      const out = await fn();
      ok.push(name);
      return out;
    } catch (e) {
      failed.push({ step: name, error: errorMessage(e) });
      return undefined;
    } finally {
      if (onProgress) onProgress(name);
    }
  };

  for (const [name, fn] of STEPS) await run(name, fn);

  const details = await run('despacho:folios', foliosStep);
  for (const { name, run: fn } of details || []) await run(name, fn);

  const fetchedAt = Date.now();
  try {
    // Readiness only advances on a fully successful run; a failed run keeps the
    // previous good timestamp and records the attempt separately.
    if (failed.length === 0) {
      await kvSet(`snap:${TURNO_META_KEY}`, { data: { fetchedAt, ok, failed }, fetchedAt });
    }
    await kvSet(`snap:${LAST_ATTEMPT_KEY}`, { data: { attemptedAt: fetchedAt, ok, failed }, fetchedAt });
  } catch {
    // Meta write failure must not hide the result.
  }
  return { ok, failed, fetchedAt };
}

/** @returns {Promise<{ fetchedAt: number | null, stale: boolean }>} */
export async function getTurnoStatus() {
  const meta = await getSnapshotMeta(TURNO_META_KEY);
  if (!meta) return { fetchedAt: null, stale: true };
  return { fetchedAt: meta.fetchedAt, stale: Date.now() - meta.fetchedAt > STALE_AFTER_MS };
}
