import { vi } from 'vitest'
import { TENANT, makeRes } from './inventoryImportFakes.js'

export { TENANT, makeRes }

/**
 * Peticion y base falsas para las pruebas de la importacion de Surtido.
 * Recuerdan sesiones, eventos y seguimientos confirmados y registran cada llamada.
 * Cajas de ORD1: A (1), B (2 unidades), C (1). Total esperado 4.
 */

export const BOXES = [
  { canonical: '11111111/1', codes: ['11111111/1'], quantity: 1 },
  { canonical: '11111111/2', codes: ['11111111/2'], quantity: 2 },
  { canonical: '11111111/3', codes: ['11111111/3'], quantity: 1 },
]

export const makeOrder = (no, overrides = {}) => ({
  outbound_order_no: no,
  third_order_no: `T-${no}`,
  receiver_name: 'Destino SA',
  logistics_track_no: 'TR-1',
  logistics_channel: 'Canal',
  outbound_delivery_at: '2026-12-01 09:00',
  total_expected: 4,
  expected_boxes: BOXES,
  ...overrides,
})

export const makeRow = (n, overrides = {}) => ({
  row: n,
  referencia: '',
  orden_salida: 'ORD1',
  codigo_caja: `11111111/${n}`,
  fecha_hora: '2026-12-01 10:00',
  operador: 'Ana@X.com',
  cantidad: '',
  ubicacion: '',
  notas: '',
  tarima_ref: '',
  ...overrides,
})

export function makeStore({
  sessions = [], tracking = [], okEvents = [], plan = { limit: null, used: 0 },
  failOn = null, onLock = null, sessionRace = 0,
} = {}) {
  return {
    sessions: [...sessions], tracking: [...tracking], events: [...okEvents], plan, failOn, onLock,
    sessionRace, log: [], queue: Promise.resolve(), seq: 0,
  }
}

const orderList = (params) => [].concat(params[1])

function countsFor(events, sessionIds) {
  const byKey = new Map()
  for (const e of events.filter((ev) => sessionIds.includes(ev.session_id))) {
    const key = `${e.session_id}|${e.box_key}`
    byKey.set(key, (byKey.get(key) || 0) + e.n)
  }
  return [...byKey].map(([key, n]) => ({ session_id: key.split('|')[0], box_key: key.split('|')[1], n }))
}

function sharedQuery(store, pending, sql, params) {
  const sessions = [...store.sessions, ...pending.sessions]
  const tracking = [...store.tracking, ...pending.tracking]
  if (sql.includes('FROM usuarios')) {
    return { rows: [{ id: 5, email: 'ana@x.com', nombre_completo: 'Ana Lopez' }, { id: 6, email: 'luis@x.com', nombre_completo: 'Luis Paz' }] }
  }
  if (sql.includes('FOR UPDATE OF t')) return { rows: [{ lim: store.plan.limit }] }
  if (sql.includes('surtido_limit')) return { rows: [{ surtido_limit: store.plan.limit }] }
  if (sql.includes('COUNT(*) FROM pick_order_tracking')) {
    return { rows: [{ count: String(Number(store.plan.used) + store.tracking.filter((t) => t.created).length + pending.tracking.length) }] }
  }
  if (sql.includes('SELECT * FROM pick_order_tracking LIMIT 0')) {
    return { rows: [], fields: ['third_order_no', 'receiver_name', 'logistics_track_no', 'logistics_channel', 'outbound_delivery_at', 'outbound_box_count', 'updated_at'].map((name) => ({ name })) }
  }
  if (sql.includes('FROM pick_order_tracking WHERE tenant_id')) {
    return { rows: tracking.filter((t) => orderList(params).includes(t.outbound_order_no)) }
  }
  if (sql.includes('DISTINCT ON (outbound_order_no)')) {
    return { rows: sessions.filter((s) => orderList(params).includes(s.outbound_order_no)) }
  }
  if (sql.includes('LIMIT 1 FOR UPDATE')) {
    return { rows: sessions.filter((s) => s.outbound_order_no === params[1]).slice(0, 1) }
  }
  if (sql.includes('FROM pick_events WHERE tenant_id') && sql.includes('GROUP BY')) {
    return { rows: countsFor([...store.events, ...pending.events], [].concat(params[1])) }
  }
  return null
}

const unpack = (params, start, size) => {
  const out = []
  for (let i = start; i < params.length; i += size) out.push(params.slice(i, i + size))
  return out
}

function insertSession(store, pending, params) {
  if (store.sessionRace > 0) {
    store.sessionRace -= 1
    store.sessions.push({
      id: 'racer', outbound_order_no: params[1], status: 'open', total_expected: 4, total_scanned: 0, notes: null, expected_boxes: [],
    })
    throw Object.assign(new Error('duplicate key pick_sessions_open_per_order'), { code: '23505' })
  }
  store.seq += 1
  const id = `session-${store.seq}`
  pending.sessions.push({
    id, outbound_order_no: params[1], status: 'open', total_expected: params[4], total_scanned: 0,
    notes: params[6], expected_boxes: JSON.parse(params[11]), created: true,
  })
  return { rows: [{ id, status: 'open' }] }
}

function insertEvents(pending, params) {
  pending.events.push(...unpack(params, 3, 8).map(([, , box, qty]) => ({ session_id: params[0], box_key: box, n: qty })))
  return { rows: [] }
}

function totals(store, pending, params) {
  const session = [...store.sessions, ...pending.sessions].find((s) => s.id === params[0])
  const events = [...store.events, ...pending.events].filter((e) => e.session_id === params[0])
  return {
    rows: [{
      status: session.status, total_expected: session.total_expected,
      total_scanned: events.reduce((sum, e) => sum + e.n, 0), completed_at: null,
      last_scan_at: new Date('2026-12-01T17:00:00Z'),
    }],
  }
}

function txQuery(store, pending, sql, params) {
  const shared = sharedQuery(store, pending, sql, params)
  if (shared) return shared
  if (sql.includes('pg_advisory_xact_lock') && store.onLock) store.onLock(store)
  if (sql.includes('INSERT INTO import_batches')) return { rows: [{ id: 'batch-1' }] }
  if (sql.includes('INSERT INTO pick_sessions')) return insertSession(store, pending, params)
  if (sql.includes('INSERT INTO pick_events')) return insertEvents(pending, params)
  if (sql.includes('INSERT INTO pick_order_tracking') && !sql.includes('validation_completed_at')) {
    if (![...store.tracking, ...pending.tracking].some((t) => t.outbound_order_no === params[1])) {
      pending.tracking.push({ outbound_order_no: params[1], status: 'pending_assignment', created: true })
    }
    return { rows: [] }
  }
  if (sql.includes('MAX(scanned_at)')) return totals(store, pending, params)
  return { rows: [] }
}

function makeTxClient(store, pending) {
  return {
    query: vi.fn(async (sql, params) => {
      store.log.push({ sql, params, via: 'tx' })
      if (store.failOn?.(sql, params)) throw new Error('relation "pick_sessions" secret_constraint')
      return txQuery(store, pending, sql, params)
    }),
  }
}

// Serializa las transacciones, como lo hace el advisory lock por tenant.
function runTransaction(store, cb) {
  const run = async () => {
    const pending = { sessions: [], events: [], tracking: [] }
    store.log.push({ sql: 'BEGIN', via: 'tx' })
    try {
      const result = await cb(makeTxClient(store, pending))
      store.sessions.push(...pending.sessions)
      store.events.push(...pending.events)
      store.tracking.push(...pending.tracking)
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
  const empty = { sessions: [], events: [], tracking: [] }
  return {
    tenantId: TENANT,
    user: { id: 99, email: 'admin@x.com' },
    fullUser: { id: 99, zona_horaria: 'America/Mexico_City', nombre_completo: 'Admin' },
    headers: {},
    body,
    tQuery: vi.fn(async (sql, params) => {
      store.log.push({ sql, params, via: 'query' })
      return sharedQuery(store, empty, sql, params) || { rows: [] }
    }),
    tTransaction: (cb) => runTransaction(store, cb),
    ...overrides,
  }
}

export async function call(handler, rows, { store = makeStore(), orders = [makeOrder('ORD1')], req = {} } = {}) {
  const res = makeRes()
  await handler(makeReq(store, { rows, orders, file_name: 'a.xlsx' }, req), res)
  return { res, store }
}

export const callsWith = (store, text) => store.log.filter((entry) => entry.sql.includes(text))
export const writes = (store) => store.log.filter((entry) => /\b(INSERT|UPDATE|DELETE)\b/.test(entry.sql))
