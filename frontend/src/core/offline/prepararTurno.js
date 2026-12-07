import api from '../services/api';
import { cachedGet, getSnapshotMeta } from './cachedGet.js';
import { kvSet, isPersistentStorage } from './kvStore.js';
import { ensureSnapshotOwner } from './snapshotOwner.js';
import { getCurrentOwner } from './currentOwner.js';
import {
  getOutboundList,
  getManualEntryReasons,
  getOrderTracking,
} from '../../modules/Surtido/services/surtidoService';
import { getBoxStock, getInventarioUbicaciones } from '../../modules/Inventario/services/inventarioService';
import {
  fetchValidationSummary,
  fetchValidationLines,
  fetchValidationEvents,
  fetchNovedadTipos,
} from '../../modules/Recepcion/services/validationData';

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
  return open.flatMap((f) => [
    [`despacho:folio:${f.id}`, `/despacho/folios/${f.id}`],
    [`despacho:folio-scans:${f.id}`, `/despacho/folios/${f.id}/scans`],
  ].map(([name, url]) => ({ name, run: () => fresh(name, url) })));
}

async function recepcionOrderStep(id) {
  const opts = { forceFresh: true };
  const summary = await fetchValidationSummary(id, opts);
  const order = summary?.order;
  // Choosing the validation mode saves to the server, so it must happen online.
  if (!order?.validation_config?.mode && !order?.validation_session_started) {
    throw new Error('NO_VALIDATION_MODE');
  }
  const total = Number(summary?.lines_meta?.total_all ?? 0);
  await fetchValidationLines(id, total, opts);
  await fetchValidationEvents(id, total, opts);
}

const MODULE_STEPS = {
  dropscan: [
    ['dropscan:operadores', () => fresh('dropscan:operadores', '/DropScan/operadores/offline-snapshot')],
    ['dropscan:empresas', () => fresh('dropscan:empresas', '/DropScan/config/empresas')],
    ['dropscan:canales', () => fresh('dropscan:canales', '/DropScan/config/canales')],
    ['dropscan:parametros', () => fresh('dropscan:parametros', '/DropScan/config/parametros')],
  ],
  surtido: [
    ['surtido:outbound', () => getOutboundList({ forceFresh: true })],
    ['surtido:razones', () => getManualEntryReasons({ forceFresh: true })],
    ['surtido:tracking', async () => {
      const res = await getOrderTracking({ days: 30 });
      if (res?.offline) throw new Error('offline fallback served');
    }],
  ],
  despacho: [
    // Validation by order matches boxes against the outbound sheet.
    ['despacho:outbound', () => getOutboundList({ forceFresh: true })],
    ['despacho:conductores', () => fresh('despacho:conductores', '/despacho/catalogs/conductores')],
    ['despacho:unidades', () => fresh('despacho:unidades', '/despacho/catalogs/unidades')],
  ],
  inventario: [
    ['inventario:stock', () => getBoxStock({ forceFresh: true })],
    ['inventario:ubicaciones', () => getInventarioUbicaciones({ forceFresh: true })],
  ],
  recepcion: [],
};

/** Modules covered by the shift-wide "prepare" button. */
const SHIFT_MODULES = ['dropscan', 'surtido', 'despacho'];

const needsOpenOrder = async () => {
  throw new Error('NO_OPEN_ORDER');
};

let persistRequested = false;

/** Asks the browser once not to evict our data. Guarded; errors are ignored. */
async function requestPersistentStorageOnce() {
  if (persistRequested) return;
  persistRequested = true;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      await navigator.storage.persist();
    }
  } catch {
    // Best effort.
  }
}

/** Collects results of independent steps; failures are reported, never thrown. */
function createRunner(onProgress) {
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
  return { ok, failed, run };
}

async function runModule(moduleKey, run, { orderIds = [] } = {}) {
  for (const [name, fn] of MODULE_STEPS[moduleKey]) await run(name, fn);

  if (moduleKey === 'despacho') {
    const details = await run('despacho:folios', foliosStep);
    for (const { name, run: fn } of details || []) await run(name, fn);
  }

  if (moduleKey === 'recepcion') {
    if (orderIds.length === 0) {
      await run('recepcion:orden', needsOpenOrder);
      return;
    }
    await run('recepcion:novedad-tipos', () => fetchNovedadTipos({ forceFresh: true }));
    for (const id of orderIds) await run(`recepcion:order:${id}`, () => recepcionOrderStep(id));
  }
}

/**
 * Downloads what one module needs before the operator cuts the network.
 * @param {string} moduleKey
 * @param {{ orderIds?: string[] }} [context] open recepcion orders
 * @returns {Promise<{ ok: string[], failed: { step: string, error: string }[] }>}
 */
export async function prepararModulo(moduleKey, context) {
  if (!MODULE_STEPS[moduleKey]) throw new Error(`Unsupported offline module: ${moduleKey}`);
  if (!(await isPersistentStorage())) {
    return { ok: [], failed: [{ step: `${moduleKey}:storage`, error: 'NO_PERSISTENT_STORAGE' }] };
  }
  await ensureSnapshotOwner(getCurrentOwner());
  const { ok, failed, run } = createRunner();
  await runModule(moduleKey, run, context);
  return { ok, failed };
}

/**
 * Downloads everything needed to work offline for a shift. Each step is
 * independent; failures are reported, never thrown. The returned fetchedAt is the
 * attempt time; `snap:turno-meta` only advances when every step succeeded.
 * @param {(step: string) => void} [onProgress]
 * @returns {Promise<{ ok: string[], failed: { step: string, error: string }[], fetchedAt: number }>}
 */
export async function prepararTurno(onProgress) {
  if (!(await isPersistentStorage())) {
    return { ok: [], failed: [{ step: 'turno:storage', error: 'NO_PERSISTENT_STORAGE' }], fetchedAt: Date.now() };
  }
  await requestPersistentStorageOnce();
  await ensureSnapshotOwner(getCurrentOwner());
  const { ok, failed, run } = createRunner(onProgress);
  for (const moduleKey of SHIFT_MODULES) await runModule(moduleKey, run);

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
