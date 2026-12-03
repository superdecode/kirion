import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeRes, TENANT } from './helpers/inventoryImportFakes.js'
import { tenantLockKey } from '../shared/utils/tenantLock.js'
import { auditLog } from '../shared/middleware/auth.js'

vi.mock('../config/database.js', () => ({
  query: () => { throw new Error('sin base en pruebas') },
  isDatabaseUnavailableError: (err) => err.code === 'ECONNRESET',
}))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, res, next) => next(),
  loadFullUser: (req, res, next) => next(),
  auditLog: vi.fn(),
}))
vi.mock('../shared/middleware/permissions.js', () => ({
  requirePermission: (path, action) => (req, res, next) => {
    if (req.permission === `${path}:${action}`) return next()
    return res.status(403).json({ error: 'Forbidden' })
  },
}))

const loadRoutes = () => import('../modules/recepcion/routes/recepcionImport.routes.js')
const now = new Date('2026-12-01T06:30:00Z')
const row = (n, changes = {}) => ({
  row: n, referencia: `R${n}`, codigo_caja: `BOX${n}`, operador: 'a@example.com',
  fecha_hora: '2026-12-01 00:15', ubicacion: 'A-1', ...changes,
})
const existing = { id: 'existing', folio: 'INB-001', inbound_order_no: 'IB1', estado: 'pendiente_validacion', mode: 'ubicacion' }
const response = (...rows) => ({ rows })

function fakeRequest(rows, { limit = null, used = 0, beforeLock, fail, orders = [] } = {}) {
  const calls = []
  const attempt = []
  const committed = []
  let count = used
  const validated = new Set()
  const scans = []
  const req = {
    body: { rows, file_name: 'recepcion.xlsx' }, user: { id: 9 }, headers: {},
    tenantId: TENANT, fullUser: { zona_horaria: 'America/Mexico_City' },
  }

  function query(sql, params, tx) {
    calls.push({ sql, params, tx })
    if (fail?.(sql, params)) throw new Error('detalle privado')
    if (sql.includes('pg_advisory_xact_lock')) {
      beforeLock?.({ sql, setUsed: (value) => { count = value }, validated })
      return response()
    }
    if (sql.includes('FROM usuarios')) return response({ id: 7, email: 'a@example.com' })
    if (sql.includes('lower(trim(folio))')) return response(...orders)
    if (sql.includes('AS normalized_code')) {
      return validated.has('line-2') ? response() : response({
        id: 'line-2', order_id: 'existing', custom_box_barcode: 'BOX2', sku: 'SKU2', normalized_code: 'BOX2',
      })
    }
    if (sql.includes('requested.day')) {
      const [, codes, days] = params
      return response(...scans.filter(({ code, day }) => codes.some((value, index) => value === code && days[index] === day)))
    }
    if (sql.includes('recepcion_limit')) return response({ lim: limit })
    if (sql.includes('COUNT(*) AS count FROM inbound_orders')) return response({ count })
    if (sql.includes('AS max_seq')) return response({ max_seq: committed.filter((call) => call.sql.includes('INSERT INTO inbound_orders')).length + 12 })
    if (sql.includes('INSERT INTO import_batches')) return response({ id: 'batch' })
    if (sql.includes('INSERT INTO inbound_orders')) return response({ id: 'new-order', folio: params[1] })
    if (sql.includes('UPDATE inbound_lines')) {
      return validated.has('line-2') ? response() : response({ id: 'line-2' })
    }
    if (sql.includes('FOR NO KEY UPDATE')) return response(...orders)
    if (sql.includes('SELECT\n       o.total_cajas')) {
      const [, order] = [...params].reverse()
      const inserted = attempt.find((call) => call.sql.includes('INSERT INTO inbound_lines'))
      return order === 'existing' ? response({ total_cajas: 2, validas: 1 })
        : response({ total_cajas: inserted.params[3].length, validas: inserted.params[3].length })
    }
    if (/^(INSERT|UPDATE)\b/.test(sql)) return response()
    throw new Error(`SQL inesperado en la prueba: ${sql}`)
  }

  req.tQuery = async (sql, params) => query(sql, params, false)
  req.tTransaction = async (cb) => {
    let result
    try {
      result = await cb({ query: async (sql, params) => {
        attempt.push({ sql, params })
        return query(sql, params, true)
      } })
      committed.push(...attempt)
      for (const { sql, params } of attempt) {
        if (sql.includes('INSERT INTO inbound_orders') && params[5] >= '2026-12-01T06:00:00.000Z') count++
        if (sql.includes('UPDATE inbound_lines')) validated.add('line-2')
        if (sql.includes('INSERT INTO inbound_scan_events')) {
          for (const [index, code] of params[4].entries()) {
            const day = params[8][index] < '2026-12-01T06:00:00.000Z' ? '2026-11-30' : '2026-12-01'
            scans.push({ code, day })
          }
        }
      }
    } finally {
      attempt.length = 0
    }
    return result
  }
  return { req, calls, committed }
}

async function invoke(handler, req) {
  const res = makeRes()
  await handler(req, res)
  expect(res.statusCode).toBe(200)
  return res.body.data
}
const find = (calls, query) => calls.find((call) => call.sql.includes(query))
const rowError = (row, code, field = null) => ({ row, code, field })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  auditLog.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('monta ambas operaciones con permiso eliminar de recepcion.recibir', async () => {
  const { default: router } = await loadRoutes()
  for (const path of ['/preview', '/commit']) {
    const layer = router.stack.find(({ route }) => route?.path === path)
    expect(layer.route.methods.post).toBe(true)
    for (const permission of ['recepcion.recibir:crear', 'recepcion.recibir:eliminar']) {
      const { req } = fakeRequest([row(1)])
      const res = makeRes()
      const guard = layer.route.stack[2].handle
      const next = vi.fn()
      guard({ ...req, permission }, res, next)
      expect(res.statusCode).toBe(permission.endsWith('eliminar') ? 200 : 403)
      expect(next).toHaveBeenCalledTimes(permission.endsWith('eliminar') ? 1 : 0)
    }
  }
})

it('crea orden, lineas y eventos marcados con el lote, recalcula estado y permite reintentar sin duplicar', async () => {
  const { commitRecepcionImport } = await loadRoutes()
  const { req, committed, calls } = fakeRequest([row(1, { cliente: 'Cliente' }), row(2, { referencia: 'R1' })])
  const data = await invoke(commitRecepcionImport, req)
  expect(data).toEqual({ batch_id: 'batch', created: [
    { reference: 'R1', folio: 'INB-20261201-0013', order_id: 'new-order', rows: 2 },
  ], rejected: [] })
  expect(find(committed, 'INSERT INTO import_batches')).toMatchObject({
    sql: expect.stringContaining("'recepcion'"), params: [TENANT, 'recepcion.xlsx', 2, 9],
  })
  expect(find(calls, 'pg_advisory_xact_lock($1')).toMatchObject({ tx: true, params: [tenantLockKey(TENANT, 'recepcion-import')] })
  expect(find(calls, 'pg_advisory_xact_lock(hashtext')).toMatchObject({ tx: true, params: [`recepcion-folio:${TENANT}:2026-12-01`] })
  expect(find(committed, 'INSERT INTO inbound_orders').params).toEqual([
    TENANT, 'INB-20261201-0013', 'Cliente', 2, 9, '2026-12-01T06:15:00.000Z', 'batch', 'R1',
  ])
  const lines = find(committed, 'INSERT INTO inbound_lines')
  expect(lines.sql).toMatch(/validated_by, validated_at, import_batch_id[\s\S]+'validada'/)
  expect(lines.params).toEqual([TENANT, 'new-order', 'batch', ['BOX1', 'BOX2'],
    [expect.any(String), expect.any(String)], [7, 7], Array(2).fill('2026-12-01T06:15:00.000Z')])
  const events = find(committed, 'INSERT INTO inbound_scan_events')
  expect(events.sql).toMatch(/scanned_by, ubicacion, scanned_at, import_batch_id[\s\S]+'correcto'/)
  expect(events.params).toEqual([TENANT, 'new-order', 'batch', lines.params[4], ['BOX1', 'BOX2'],
    [null, null], [7, 7], ['A-1', 'A-1'], Array(2).fill('2026-12-01T06:15:00.000Z')])
  expect(find(committed, 'SET cajas_validadas').params).toEqual(['new-order', TENANT, 2, 0, 2, 'completo'])
  expect(find(committed, 'UPDATE import_batches').params).toEqual(['batch', TENANT, 2])
  expect(auditLog.mock.calls.map((args) => args[4].phase).filter(Boolean)).toEqual(['started', 'finished'])
  const retry = await invoke(commitRecepcionImport, req)
  expect(retry.created).toEqual([])
  expect(retry.rejected[0].errors.map(({ code }) => code)).toEqual(['DUPLICATE_EXISTING', 'DUPLICATE_EXISTING'])
})

it('valida pendientes de una orden existente y reporta solo la caja que no coincide', async () => {
  const { commitRecepcionImport } = await loadRoutes()
  const { req, committed } = fakeRequest([
    row(2, { referencia: 'R', orden_existente: 'IB1' }), row(3, { referencia: 'R', orden_existente: 'INB-001' }),
  ], { orders: [existing], limit: 0 })
  const data = await invoke(commitRecepcionImport, req)
  expect(data.created).toEqual([{ reference: 'R', folio: 'INB-001', order_id: 'existing', rows: 1 }])
  expect(data.rejected[0]).toMatchObject({ rowNumbers: [3], errors: [rowError(3, 'BOX_NOT_PENDING', 'codigo_caja')] })
  expect(find(committed, 'INSERT INTO inbound_orders')).toBeUndefined()
  expect(find(committed, 'UPDATE inbound_lines')).toMatchObject({
    sql: expect.stringContaining("estado_validacion = 'pendiente'"),
    params: [TENANT, 'existing', 'batch', ['line-2'], ['BOX2'], [7], ['2026-12-01T06:15:00.000Z']],
  })
  expect(find(committed, 'SET cajas_validadas').params).toEqual(['existing', TENANT, 1, 0, 1, 'en_validacion'])
})

it('conserva los grupos siguientes tras revertir una escritura fallida', async () => {
  const { commitRecepcionImport } = await loadRoutes()
  const { req, committed } = fakeRequest([row(1), row(2)], {
    limit: 1, fail: (sql, params) => sql.includes('INSERT INTO inbound_scan_events') && params[4][0] === 'BOX1',
  })
  const data = await invoke(commitRecepcionImport, req)
  expect(data.created.map(({ reference }) => reference)).toEqual(['R2'])
  expect(data.rejected[0].errors).toEqual([rowError(1, 'IMPORT_FAILED')])
  expect(committed.filter(({ sql }) => sql.includes('INSERT INTO inbound_orders')).map(({ params }) => params[7])).toEqual(['R2'])
  expect(JSON.stringify(data)).not.toContain('detalle privado')
})

it('usa el mismo mes local en vista previa y bajo el lock y admite el historico cuando se agota el cupo', async () => {
  const { previewRecepcionImport, commitRecepcionImport } = await loadRoutes()
  const { req, calls } = fakeRequest([
    row(1, { fecha_hora: '2026-11-30 23:30' }),
    row(2),
  ], { limit: 1, beforeLock: ({ setUsed }) => setUsed(1) })
  const preview = await invoke(previewRecepcionImport, req)
  expect(preview.planLimit).toEqual({ limit: 1, used: 0, remaining: 1, requested: 1, rejected: 0 })
  expect(preview.groups.every(({ valid }) => valid)).toBe(true)
  expect(calls.every(({ tx }) => !tx)).toBe(true)
  const data = await invoke(commitRecepcionImport, req)
  expect(data.created.map(({ reference }) => reference)).toEqual(['R1'])
  expect(data.rejected[0].errors).toEqual([rowError(2, 'PLAN_LIMIT_REACHED')])
  const counts = calls.filter(({ sql }) => sql.includes('COUNT(*) AS count FROM inbound_orders'))
  expect(counts.some(({ tx }) => tx)).toBe(true)
  expect(counts.every(({ params }) => JSON.stringify(params) === JSON.stringify([TENANT, '2026-12-01', 'America/Mexico_City']))).toBe(true)
})
