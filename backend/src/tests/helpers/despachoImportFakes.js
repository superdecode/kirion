import { vi } from 'vitest'
import { TENANT, makeRes } from './inventoryImportFakes.js'

export { TENANT, makeRes }

/**
 * Peticion y base falsas para las pruebas de la importacion de Despacho.
 * Solo recuerdan lo confirmado (folios, ordenes y escaneos) y registran cada llamada.
 */

export const makeRow = (n, overrides = {}) => ({
  row: n,
  referencia: `R${n}`,
  tipo: 'por_orden',
  conductor: 'Pedro Ruiz',
  unidad: 'abc-123',
  fecha_salida: '2026-12-01',
  destino: '',
  orden_salida: `ORD${n}`,
  codigo_caja: `1234567${n}/1`,
  fecha_hora: '2026-12-01 10:00',
  operador: 'Ana@X.com',
  tarima_ref: '',
  ...overrides,
})

export function makeStore({
  scans = [], conflicts = [], failOn = null, plan = { limit: null, used: 0 },
  folioCollisions = 0, existingFolios = 0, onLock = null,
} = {}) {
  return {
    scans: [...scans], conflicts: [...conflicts], folios: [], orders: [], created: [],
    failOn, log: [], plan, folioCollisions, existingFolios, onLock, queue: Promise.resolve(),
  }
}

const CONDUCTORES = [{ id: 'c1', nombre: 'Pedro Ruiz' }, { id: 'c2', nombre: 'Dup' }, { id: 'c3', nombre: 'DUP' }]
const UNIDADES = [{ id: 'u1', placa: 'ABC-123' }]

function orderConflicts(store, params) {
  const wanted = params[1]
  const fromFolios = store.orders.filter((o) => wanted.includes(o.orderNo)).map((o) => ({
    outbound_order_no: o.orderNo, reason: 'folio', folio_numero: o.folioNumero,
  }))
  const fixed = store.conflicts.filter((c) => wanted.includes(c.outbound_order_no))
  return { rows: [...fixed, ...fromFolios] }
}

function existingScans(store, params) {
  const wanted = params[1]
  return {
    rows: store.scans.filter((s) => wanted.includes(s.codigo_caja)).map((s) => ({
      codigo_caja: s.codigo_caja, validated_at: new Date(s.validated_at), folio_numero: s.folio_numero || 'DSP-OLD-01',
      order_no: s.order_no ?? null,
    })),
  }
}

function sharedQuery(store, sql, params) {
  if (sql.includes('FROM usuarios')) {
    return { rows: [{ id: 5, email: 'ana@x.com', nombre_completo: 'Ana Lopez' }, { id: 6, email: 'luis@x.com', nombre_completo: 'Luis Paz' }] }
  }
  if (sql.includes('FROM dispatch_conductores')) return { rows: CONDUCTORES }
  if (sql.includes('FROM dispatch_unidades')) return { rows: UNIDADES }
  if (sql.includes('despacho_limit')) return { rows: [{ despacho_limit: store.plan.limit }] }
  if (sql.includes('AS count FROM dispatch_folios')) return { rows: [{ count: Number(store.plan.used) + store.folios.length }] }
  if (sql.includes('DISTINCT ON (fo.outbound_order_no)')) return orderConflicts(store, params)
  if (sql.includes('SELECT s.codigo_caja')) return existingScans(store, params)
  return null
}

const unpack = (params, start, size) => {
  const out = []
  for (let i = start; i < params.length; i += size) out.push(params.slice(i, i + size))
  return out
}

function folioNumberQuery(store, pending, sql, params) {
  const prefix = params[1].replace('%', '')
  const taken = [...store.folios, ...pending.folios].filter((f) => f.numero.startsWith(prefix)).length
  if (sql.includes('MAX(CAST')) return { rows: [{ max_seq: store.existingFolios + taken + 50 }] }
  return { rows: [{ count: String(store.existingFolios + taken) }] }
}

function insertFolio(store, pending, params) {
  if (store.folioCollisions > 0) {
    store.folioCollisions -= 1
    throw Object.assign(new Error('duplicate key'), { code: '23505' })
  }
  const id = `folio-${store.folios.length + pending.folios.length + 1}`
  pending.folios.push({ id, numero: params[0], params })
  return { rows: [{ id, folio_numero: params[0] }] }
}

function insertOrders(pending, params) {
  const rows = unpack(params, 3, 3).map(([orderNo, notas, expected], i) => ({
    id: `order-${pending.orders.length + i + 1}`, orderNo, notas, expected, folioNumero: pending.folios.at(-1)?.numero,
  }))
  pending.orders.push(...rows)
  return { rows: rows.map((o) => ({ id: o.id, outbound_order_no: o.orderNo })) }
}

function insertScans(pending, params) {
  pending.scans.push(...unpack(params, 3, 6).map(([orderId, code, tarima, matched, by, at]) => ({
    codigo_caja: code, folio_order_id: orderId, tarima_ref: tarima, matched_order_no: matched, validated_by: by, validated_at: at,
    folio_numero: pending.folios.at(-1)?.numero,
  })))
  return { rows: [] }
}

function txQuery(store, pending, sql, params) {
  const shared = sharedQuery(store, sql, params)
  if (shared) return shared
  if (sql.includes('pg_advisory_xact_lock') && store.onLock) store.onLock(store)
  if (sql.includes('INSERT INTO import_batches')) return { rows: [{ id: 'batch-1' }] }
  if (sql.includes('folio_numero LIKE')) return folioNumberQuery(store, pending, sql, params)
  if (sql.includes('INSERT INTO dispatch_folios')) return insertFolio(store, pending, params)
  if (sql.includes('INSERT INTO dispatch_folio_orders')) return insertOrders(pending, params)
  if (sql.includes('INSERT INTO dispatch_order_scans')) return insertScans(pending, params)
  return { rows: [] }
}

function makeTxClient(store, pending) {
  return {
    query: vi.fn(async (sql, params) => {
      store.log.push({ sql, params, via: 'tx' })
      if (store.failOn?.(sql, params)) throw new Error('relation "dispatch_folios" secret_constraint')
      return txQuery(store, pending, sql, params)
    }),
  }
}

// Serializa las transacciones, como lo hace el advisory lock por tenant.
function runTransaction(store, cb) {
  const run = async () => {
    const pending = { folios: [], orders: [], scans: [] }
    store.log.push({ sql: 'BEGIN', via: 'tx' })
    try {
      const result = await cb(makeTxClient(store, pending))
      store.folios.push(...pending.folios)
      store.orders.push(...pending.orders)
      store.scans.push(...pending.scans.map((s) => ({ ...s, order_no: s.matched_order_no })))
      store.log.push({ sql: 'COMMIT', via: 'tx' })
      return result
    } catch (err) {
      store.log.push({ sql: 'ROLLBACK', via: 'tx' })
      throw err
    }
  }
  const next = store.queue.then(run)
  store.queue = next.catch(() => {})
  return next
}

export function makeReq(store, body, overrides = {}) {
  return {
    tenantId: TENANT,
    user: { id: 99 },
    fullUser: { zona_horaria: 'America/Mexico_City' },
    headers: {},
    body,
    tQuery: vi.fn(async (sql, params) => {
      store.log.push({ sql, params, via: 'query' })
      return sharedQuery(store, sql, params) || { rows: [] }
    }),
    tTransaction: (cb) => runTransaction(store, cb),
    ...overrides,
  }
}

export async function call(handler, rows, { store = makeStore(), file_name = 'a.xlsx', req = {} } = {}) {
  const res = makeRes()
  await handler(makeReq(store, { rows, file_name }, req), res)
  return { res, store }
}

export const callsWith = (store, text) => store.log.filter((entry) => entry.sql.includes(text))
export const writes = (store) => store.log.filter((entry) => /\b(INSERT|UPDATE|DELETE)\b/.test(entry.sql))
