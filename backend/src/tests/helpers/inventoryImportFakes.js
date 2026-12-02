import { vi } from 'vitest'

/**
 * Peticion, respuesta y base falsas para las pruebas de las rutas de importacion.
 */

export const TENANT = '11111111-1111-4111-8111-111111111111'

export const makeRow = (n, overrides = {}) => ({
  row: n,
  referencia: `R${n}`,
  fecha_hora: '2026-04-05 10:00',
  operador: 'Ana@X.com',
  tipo: 'unificado',
  ubicacion_origen: 'REC-1',
  codigo: `1234567${n}/1`,
  estado: 'ok',
  ...overrides,
})

const DEFAULT_DAY = '2026-04-05'
const localDayOf = (iso) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date(iso))

export const storedScan = (scan) => (typeof scan === 'string'
  ? { normalized_code: scan, code2: null, day: DEFAULT_DAY }
  : { code2: null, day: DEFAULT_DAY, ...scan })

// Base falsa: solo recuerda los escaneos confirmados y registra cada llamada.
export function makeStore({ committed = [], failOn = null } = {}) {
  return { scans: committed.map(storedScan), failOn, log: [], sessions: 0, queue: Promise.resolve() }
}

// Mismo criterio que la consulta real: dia local y codigo principal o secundario.
function matchingScans(store, [, codes, days]) {
  return {
    rows: store.scans.filter((scan) => days.includes(scan.day)
      && (codes.includes(scan.normalized_code) || codes.includes(scan.code2))),
  }
}

function makeTxClient(store, pending) {
  return {
    query: vi.fn(async (sql, params) => {
      store.log.push({ sql, params, via: 'tx' })
      if (store.failOn?.(sql, params)) throw new Error('duplicate key violates "secret_constraint"')
      if (sql.includes('INSERT INTO import_batches')) return { rows: [{ id: 'batch-1' }] }
      if (sql.includes('FROM inv_scans')) return matchingScans(store, params)
      if (sql.includes('INSERT INTO inv_sessions')) {
        pending.sessions += 1
        return { rows: [{ id: `session-${store.sessions + 1}`, tarima_code: params[7] }] }
      }
      if (sql.includes('AS n')) return { rows: [{ n: store.sessions + 1 }] }
      // Parametros por escaneo: 13; el codigo normalizado es el cuarto.
      if (sql.includes('INSERT INTO inv_scans')) {
        for (let i = 0; i < params.length; i += 13) {
          pending.scans.push({ normalized_code: params[i + 3], code2: params[i + 4], day: localDayOf(params[i + 11]) })
        }
      }
      return { rows: [] }
    }),
  }
}

// Serializa las transacciones, como lo hace el advisory lock por tenant.
function runTransaction(store, cb) {
  const run = async () => {
    const pending = { scans: [], sessions: 0 }
    store.log.push({ sql: 'BEGIN', via: 'tx' })
    try {
      const result = await cb(makeTxClient(store, pending))
      store.scans.push(...pending.scans)
      store.sessions += pending.sessions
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
      if (sql.includes('FROM usuarios')) return { rows: [{ id: 5, email: 'ana@x.com' }] }
      if (sql.includes('FROM dev_ubicaciones')) return { rows: [{ id: 7, codigo: 'A-01' }] }
      if (sql.includes('FROM inv_scans')) return matchingScans(store, params)
      return { rows: [] }
    }),
    tTransaction: (cb) => runTransaction(store, cb),
    ...overrides,
  }
}

export function makeRes() {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.json = (body) => { res.body = body; return res }
  return res
}

export async function call(handler, rows, { store = makeStore(), file_name = 'a.xlsx', req = {} } = {}) {
  const res = makeRes()
  await handler(makeReq(store, { rows, file_name }, req), res)
  return { res, store }
}

export const callsWith = (store, text) => store.log.filter((entry) => entry.sql.includes(text))
export const writes = (store) => store.log.filter((entry) => /\b(INSERT|UPDATE|DELETE)\b/.test(entry.sql))
