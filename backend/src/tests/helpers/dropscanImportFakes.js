import { vi } from 'vitest'
import { TENANT, makeRes } from './inventoryImportFakes.js'

export { TENANT, makeRes }

/**
 * Peticion y base falsas para las pruebas de la importacion de DropScan.
 * Solo recuerdan lo confirmado (guias y tarimas) y registran cada llamada.
 */

export const makeRow = (n, overrides = {}) => ({
  row: n,
  referencia: `R${n}`,
  empresa: 'Acme',
  canal: 'Mercado Libre',
  fecha_hora: '2026-12-01 10:00',
  operador: 'Ana@X.com',
  codigo_guia: `GUIA${n}`,
  ...overrides,
})

const GUIA_PARAMS = 9

export function makeStore({
  committed = [], failOn = null, plan = { guide_limit: null, used_count: 0 }, parametros = null,
  codeCollisions = 0, tarimaSeq = 0, gone = false,
} = {}) {
  return {
    guias: [...committed], tarimas: [], failOn, log: [], plan, parametros, codeCollisions, tarimaSeq, gone,
    queue: Promise.resolve(),
  }
}

const config = (store, sql) => {
  if (sql.includes("'parametros'")) {
    return { rows: store.parametros ? [{ config_json: store.parametros }] : [] }
  }
  return { rows: [{ id: 1, tipo: 'empresa', nombre: 'Acme' }, { id: 2, tipo: 'canal', nombre: 'Mercado Libre' }] }
}

function sharedQuery(store, sql, params) {
  if (sql.includes('FROM usuarios')) return { rows: [{ id: 5, email: 'ana@x.com', nombre_completo: 'Ana Lopez' }] }
  if (sql.includes('FROM configuraciones')) return config(store, sql)
  if (sql.includes('guide_limit')) return { rows: [{ guide_limit: store.plan.guide_limit }] }
  if (sql.includes('COUNT(*) AS count FROM guias')) return { rows: [{ count: store.plan.used_count }] }
  if (sql.includes('SELECT DISTINCT codigo_guia FROM guias')) {
    return { rows: store.guias.filter((code) => params[1].includes(code)).map((code) => ({ codigo_guia: code })) }
  }
  return null
}

function txQuery(store, pending, sql, params) {
  const shared = sharedQuery(store, sql, params)
  if (shared) return shared
  if (sql.includes('INSERT INTO import_batches')) return { rows: [{ id: 'batch-1' }] }
  if (sql.includes('MAX(CAST')) return { rows: [{ max_seq: store.tarimaSeq + store.tarimas.length + pending.tarimas.length || null }] }
  if (sql.includes('INSERT INTO tarimas')) {
    if (store.codeCollisions > 0) {
      store.codeCollisions -= 1
      throw Object.assign(new Error('duplicate key'), { code: '23505' })
    }
    pending.tarimas.push(params[0])
    return { rows: [{ id: `tarima-${store.tarimas.length + pending.tarimas.length}`, codigo: params[0] }] }
  }
  if (sql.includes('INSERT INTO guias')) {
    for (let i = 0; i < params.length; i += GUIA_PARAMS) pending.guias.push(params[i])
  }
  return { rows: [] }
}

function makeTxClient(store, pending) {
  return {
    query: vi.fn(async (sql, params) => {
      store.log.push({ sql, params, via: 'tx' })
      if (store.failOn?.(sql, params)) throw new Error('relation "guias" secret_constraint')
      return txQuery(store, pending, sql, params)
    }),
  }
}

// Serializa las transacciones, como lo hace el advisory lock por tenant.
function runTransaction(store, cb) {
  const run = async () => {
    const pending = { guias: [], tarimas: [] }
    store.log.push({ sql: 'BEGIN', via: 'tx' })
    try {
      const result = await cb(makeTxClient(store, pending))
      store.guias.push(...pending.guias)
      store.tarimas.push(...pending.tarimas)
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
