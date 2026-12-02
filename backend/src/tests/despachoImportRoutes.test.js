import { vi, describe, it, expect, beforeEach } from 'vitest'
import {
  TENANT, makeRow, makeStore, makeReq, makeRes, call, callsWith, writes,
} from './helpers/despachoImportFakes.js'

// Nada de estas pruebas puede tocar una base: auth y database quedan simulados.
vi.mock('../config/database.js', () => ({
  query: vi.fn(() => { throw new Error('sin base en pruebas') }),
  isDatabaseUnavailableError: (error) => error?.code === 'ECONNRESET',
}))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, res, next) => next(),
  loadFullUser: (req, res, next) => next(),
  auditLog: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../shared/middleware/permissions.js', () => ({
  requirePermission: vi.fn(() => (req, res, next) => next()),
}))

const { default: router, previewDespachoImport, commitDespachoImport } =
  await import('../modules/despacho/routes/despachoImport.routes.js')
const { auditLog } = await import('../shared/middleware/auth.js')
const { requirePermission } = await import('../shared/middleware/permissions.js')
const { tenantLockKey } = await import('../shared/utils/tenantLock.js')
const permissionCalls = [...requirePermission.mock.calls]

beforeEach(() => {
  auditLog.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const folioNo = (n) => expect.stringMatching(new RegExp(`^DSP-\\d{8}-${String(n).padStart(2, '0')}$`))

describe('router', () => {
  it('exposes preview and commit only to the despacho.folios eliminar level', () => {
    expect(router.stack.map((layer) => layer.route.path)).toEqual(['/preview', '/commit'])
    expect(permissionCalls).toContainEqual(['despacho.folios', 'eliminar'])
    expect(permissionCalls).toHaveLength(1)
  })
})

describe.each([['preview', previewDespachoImport], ['commit', commitDespachoImport]])('%s input validation', (_n, handler) => {
  it.each([
    ['missing', undefined, 'NO_ROWS'],
    ['empty', [], 'NO_ROWS'],
    ['too many', Array.from({ length: 5001 }, (_, i) => makeRow(i + 1)), 'TOO_MANY_ROWS'],
    ['object cell', [makeRow(1, { codigo_caja: { a: 1 } })], 'INVALID_ROWS'],
    ['NUL in a cell', [makeRow(1, { conductor: 'a\u0000b' })], 'INVALID_ROWS'],
    ['repeated row number', [makeRow(1), makeRow(2, { row: 1 })], 'INVALID_ROWS'],
    ['cell over the cap', [makeRow(1, { codigo_caja: 'x'.repeat(256) })], 'INVALID_ROWS'],
    ['orden_salida over the cap', [makeRow(1, { orden_salida: 'x'.repeat(256) })], 'INVALID_ROWS'],
  ])('rejects %s with 400 and no database access', async (_case, rows, code) => {
    const { res, store } = await call(handler, rows)
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ success: false, error: code, code })
    expect(store.log).toEqual([])
  })

  it('answers a generic 500 without leaking the database message', async () => {
    const { res } = await call(handler, [makeRow(1)], {
      req: { tQuery: async () => { throw new Error('relation "usuarios" is broken') } },
    })
    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ success: false, error: 'IMPORT_FAILED', code: 'IMPORT_FAILED' })
  })
})

describe('previewDespachoImport', () => {
  it('writes nothing and replaces the scans with counts', async () => {
    const { res, store } = await call(previewDespachoImport, [
      makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'A', orden_salida: 'ORD1' }), makeRow(3, { operador: 'no@x.com' }),
    ])
    expect(writes(store)).toEqual([])
    const { data } = res.body
    expect(data.summary).toEqual({ records: 1, groups: 1, rows: 2, rejectedRows: 1 })
    expect(data.planLimit).toEqual({ limit: null, used: 0 })
    const [valid, invalid] = data.groups
    expect(valid.record).toEqual({
      tipo: 'por_orden', conductorId: 'c1', conductorName: 'Pedro Ruiz', unidadId: 'u1', unidadName: 'ABC-123',
      fechaSalida: '2026-12-01T00:00:00.000Z', destino: null, operatorId: 5, operatorName: 'Ana Lopez',
      validarPorTarimas: false, boxCount: 2, orderCount: 1, orders: [{ orderNo: 'ORD1', boxCount: 2 }],
    })
    expect(invalid.errors).toEqual([{ row: 3, field: 'operador', code: 'UNKNOWN_OPERATOR' }])
  })

  it('filters every lookup by tenant and reads only active catalog entries and users', async () => {
    const { store } = await call(previewDespachoImport, [makeRow(1)])
    for (const entry of store.log) {
      expect(entry.sql).toContain('$1')
      expect(entry.params[0]).toBe(TENANT)
    }
    expect(callsWith(store, 'FROM usuarios')[0].sql).toContain("estado = 'ACTIVO'")
    expect(callsWith(store, 'FROM dispatch_conductores')[0].sql).toContain('activo = true')
    expect(callsWith(store, 'FROM dispatch_unidades')[0].sql).toContain('activo = true')
  })

  it('reports box and order conflicts found in the database', async () => {
    const store = makeStore({
      scans: [{ codigo_caja: '12345671/1', validated_at: '2026-12-01T16:00:00Z', order_no: 'ORD1' }],
      conflicts: [{ outbound_order_no: 'ORD2', reason: 'cancelled', folio_numero: null }],
    })
    const { res } = await call(previewDespachoImport, [makeRow(1), makeRow(2)], { store })
    expect(res.body.data.groups.flatMap((g) => g.errors)).toEqual([
      { row: 1, field: 'codigo_caja', code: 'DUPLICATE_CROSS_FOLIO' },
      { row: 2, field: 'orden_salida', code: 'ORDER_CANCELLED' },
    ])
  })

  it('shows the plan usage and rejects the excess folios', async () => {
    const store = makeStore({ plan: { limit: 10, used: '9' } })
    const { res } = await call(previewDespachoImport, [makeRow(1), makeRow(2)], { store })
    expect(res.body.data.planLimit).toEqual({ limit: 10, used: 9, remaining: 1, requested: 2, rejected: 1 })
    expect(res.body.data.groups[1].errors).toEqual([{ row: 2, field: null, code: 'PLAN_LIMIT_REACHED' }])
  })

  it('M3: planLimit tells how many folios the import asks for, what is left and how many do not fit', async () => {
    const preview = async (plan, rows) => (await call(previewDespachoImport, rows, { store: makeStore({ plan }) })).res.body.data.planLimit
    expect(await preview({ limit: 10, used: 2 }, [makeRow(1), makeRow(2)])).toEqual({ limit: 10, used: 2, remaining: 8, requested: 2, rejected: 0 })
    expect(await preview({ limit: 10, used: 8 }, [makeRow(1), makeRow(2)])).toEqual({ limit: 10, used: 8, remaining: 2, requested: 2, rejected: 0 })
    expect(await preview({ limit: 10, used: 10 }, [makeRow(1)])).toEqual({ limit: 10, used: 10, remaining: 0, requested: 1, rejected: 1 })
    // Invalid folios do not ask for allowance.
    expect(await preview({ limit: 10, used: 0 }, [makeRow(1, { operador: 'no@x.com' }), makeRow(2)])).toMatchObject({ requested: 1, rejected: 0 })
  })

  it('does not count the month when the plan has no limit', async () => {
    const { store } = await call(previewDespachoImport, [makeRow(1)])
    expect(callsWith(store, 'AS count FROM dispatch_folios')).toEqual([])
  })
})

describe('commitDespachoImport', () => {
  it('writes a closed folio with the batch mark, original dates and per-scan operator', async () => {
    const { res, store } = await call(commitDespachoImport, [
      makeRow(1, { referencia: 'A', fecha_hora: '2026-12-01 10:05', operador: 'luis@x.com', tarima_ref: 'T1' }),
      makeRow(2, { referencia: 'A', fecha_hora: '2026-12-01 10:00', orden_salida: 'ORD1' }),
      makeRow(3, { operador: 'no@x.com' }),
    ])
    const [folio] = callsWith(store, 'INSERT INTO dispatch_folios')
    expect(folio.sql).toContain("'cerrado'")
    expect(folio.params).toEqual([
      folioNo(1), TENANT, 'c1', 'u1', 5, '2026-12-01T00:00:00.000Z', 'por_orden', null, true, 'batch-1', 'A',
    ])
    const [orders] = callsWith(store, 'INSERT INTO dispatch_folio_orders')
    expect(orders.params).toEqual([TENANT, 'folio-1', 'batch-1', 'ORD1', null, 2])
    const [scans] = callsWith(store, 'INSERT INTO dispatch_order_scans')
    expect(scans.sql).toContain('clock_timestamp()')
    expect(scans.params).toEqual([
      TENANT, 'folio-1', 'batch-1',
      'order-1', '12345672/1', null, null, 5, '2026-12-01T16:00:00.000Z',
      'order-1', '12345671/1', 'T1', null, 6, '2026-12-01T16:05:00.000Z',
    ])
    expect(res.body.data.batch_id).toBe('batch-1')
    expect(res.body.data.created).toEqual([{ reference: 'A', folio_numero: folio.params[0], rows: 2 }])
    expect(res.body.data.rejected[0]).toMatchObject({ rowNumbers: [3], valid: false, record: null })
  })

  it('stores the operator of the first scan on the folio and flags validar_por_tarimas only with tarima_ref', async () => {
    const { store } = await call(commitDespachoImport, [
      makeRow(1, { referencia: 'A', fecha_hora: '2026-12-01 11:00', operador: 'luis@x.com', tarima_ref: 'T9' }),
      makeRow(2, { referencia: 'A', fecha_hora: '2026-12-01 09:00', orden_salida: 'ORD1' }),
    ])
    const [folio] = callsWith(store, 'INSERT INTO dispatch_folios')
    expect(folio.params[4]).toBe(5)
    expect(folio.sql).toMatch(/validar_por_tarimas/)
    expect(folio.params).toContain(true)
  })

  it('por_destino writes matched_order_no and buckets rows without order under SIN-ORDEN', async () => {
    const { store } = await call(commitDespachoImport, [
      makeRow(1, { referencia: 'D', tipo: 'por_destino', destino: 'Norte', orden_salida: 'ORD9' }),
      makeRow(2, { referencia: 'D', tipo: 'por_destino', destino: 'Norte', orden_salida: '' }),
    ])
    const [folio] = callsWith(store, 'INSERT INTO dispatch_folios')
    expect(folio.params[7]).toBe('Norte')
    const [orders] = callsWith(store, 'INSERT INTO dispatch_folio_orders')
    expect(orders.params.slice(3)).toEqual(['ORD9', null, 1, 'SIN-ORDEN', '{"forced_no_order":true}', 1])
    const [scans] = callsWith(store, 'INSERT INTO dispatch_order_scans')
    expect(scans.params.filter((_, i) => i >= 3 && (i - 3) % 6 === 3)).toEqual(['ORD9', null])
  })

  it('M2: expected box count of each order equals the boxes imported for it, recipient stays empty', async () => {
    const { store } = await call(commitDespachoImport, [
      makeRow(1, { referencia: 'A', orden_salida: 'ORD1', codigo_caja: '11111111/1' }),
      makeRow(2, { referencia: 'A', orden_salida: 'ORD1', codigo_caja: '11111111/2' }),
      makeRow(3, { referencia: 'A', orden_salida: 'ORD1', codigo_caja: '11111111/3' }),
      makeRow(4, { referencia: 'A', orden_salida: 'ORD2', codigo_caja: '22222222/1' }),
    ])
    const [orders] = callsWith(store, 'INSERT INTO dispatch_folio_orders')
    expect(orders.sql).toContain('bultos_esperados')
    expect(orders.sql).not.toContain('destinatario')
    expect(orders.params.slice(3)).toEqual(['ORD1', null, 3, 'ORD2', null, 1])
    // The progress statement is the capture rule: expected > 0 and scanned >= expected -> cargado.
    const [progress] = callsWith(store, 'UPDATE dispatch_folio_orders')
    expect(progress.sql).toContain("COALESCE(o.bultos_esperados, 0) > 0 AND counts.scanned >= o.bultos_esperados THEN 'cargado'")
  })

  it('syncs order progress in one statement, then counts the batch with exact rows', async () => {
    const { store } = await call(commitDespachoImport, [makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'A' })])
    expect(callsWith(store, 'UPDATE dispatch_folio_orders')).toHaveLength(1)
    expect(callsWith(store, 'UPDATE dispatch_folio_orders')[0].params).toEqual(['folio-1', TENANT])
    expect(callsWith(store, 'UPDATE import_batches').map((e) => e.params)).toEqual([['batch-1', TENANT, 2]])
  })

  it('creates the batch as despacho with every row pending, and audits batch and each folio', async () => {
    const { store } = await call(commitDespachoImport, [makeRow(1), makeRow(2, { operador: 'no@x.com' })], {
      file_name: `  ${'x'.repeat(400)}  `,
    })
    const [batch] = callsWith(store, 'INSERT INTO import_batches')
    expect(batch.params).toEqual([TENANT, 'x'.repeat(255), 2, 99])
    expect(batch.sql).toContain("'despacho'")
    expect(auditLog.mock.calls[0].slice(1)).toEqual([
      'DESPACHO_IMPORT', 'import_batch', 'batch-1', { phase: 'started', file_name: 'x'.repeat(255), total_rows: 2 },
    ])
    expect(auditLog.mock.calls.map((c) => c[1])).toEqual([
      'DESPACHO_IMPORT', 'DESPACHO_FOLIO_CREATE', 'DESPACHO_FOLIO_CERRAR', 'DESPACHO_IMPORT',
    ])
    expect(auditLog.mock.calls[1].slice(2, 4)).toEqual(['dispatch_folio', 'folio-1'])
    expect(auditLog.mock.calls[1][4]).toMatchObject({ tipo: 'por_orden', orders_added: 1, imported: true, import_batch_id: 'batch-1' })
    expect(auditLog.mock.calls[3][4]).toMatchObject({ phase: 'finished', created_records: 1, created_rows: 1, rejected_rows: 1 })
  })

  it('takes the tenant lock first, revalidates, then writes in order and commits', async () => {
    const { store } = await call(commitDespachoImport, [makeRow(1)])
    const tx = store.log.filter((entry) => entry.via === 'tx')
    const start = tx.findIndex((entry) => entry.sql.includes('pg_advisory_xact_lock'))
    expect(tx[start - 1].sql).toBe('BEGIN')
    expect(tx[start].params).toEqual([tenantLockKey(TENANT, 'despacho-folio')])
    const order = [
      'DISTINCT ON (fo.outbound_order_no)', 'SELECT s.codigo_caja', 'folio_numero LIKE', 'INSERT INTO dispatch_folios',
      'INSERT INTO dispatch_folio_orders', 'INSERT INTO dispatch_order_scans', 'UPDATE dispatch_folio_orders',
      'UPDATE import_batches', 'COMMIT',
    ].map((text) => tx.findIndex((entry, i) => i > start && entry.sql.includes(text)))
    expect(order.every((index) => index > start)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order.at(-1)).toBe(tx.length - 1)
  })

  it('does not touch the folios the capture owns beyond the new folio rows', async () => {
    const { store } = await call(commitDespachoImport, [makeRow(1)])
    expect(writes(store).every((e) => /INSERT INTO (dispatch_|import_batches)|UPDATE (dispatch_folio_orders|import_batches)/.test(e.sql))).toBe(true)
  })

  it('writes one transaction per folio with exact counters and sequential numbers', async () => {
    const { res, store } = await call(commitDespachoImport, [makeRow(1), makeRow(2, { operador: 'no@x.com' }), makeRow(3)])
    expect(res.body.data.created.map((c) => c.folio_numero.slice(-2))).toEqual(['01', '02'])
    expect(store.log.filter((e) => e.sql === 'COMMIT')).toHaveLength(3)
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ created_records: 2, created_rows: 2, rejected_rows: 1 })
  })

  it('rolls back only the failing folio, with a generic error', async () => {
    const store = makeStore({ failOn: (sql, params) => sql.includes('INSERT INTO dispatch_order_scans') && params.includes('12345672/1') })
    const { res } = await call(commitDespachoImport, [makeRow(1), makeRow(2), makeRow(3)], { store })
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1', 'R3'])
    expect(res.body.data.rejected).toEqual([expect.objectContaining({
      reference: 'R2', valid: false, record: null, errors: [{ row: 2, field: null, code: 'IMPORT_FAILED' }],
    })])
    expect(JSON.stringify(res.body)).not.toContain('secret_constraint')
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ created_rows: 2, rejected_rows: 1 })
  })

  it('returns 500 and imports nothing when the batch cannot be created', async () => {
    const store = makeStore({ failOn: (sql) => sql.includes('INSERT INTO import_batches') })
    const { res } = await call(commitDespachoImport, [makeRow(1)], { store })
    expect(res.statusCode).toBe(500)
    expect(callsWith(store, 'INSERT INTO dispatch_folios')).toEqual([])
    expect(auditLog).not.toHaveBeenCalled()
  })
})

describe('folio number collisions (aborted transaction needs a savepoint)', () => {
  it('retries under a savepoint when a live capture took the number', async () => {
    const store = makeStore({ folioCollisions: 2 })
    const { res } = await call(commitDespachoImport, [makeRow(1)], { store })
    expect(callsWith(store, 'INSERT INTO dispatch_folios')).toHaveLength(3)
    expect(callsWith(store, 'ROLLBACK TO SAVEPOINT')).toHaveLength(2)
    expect(callsWith(store, 'RELEASE SAVEPOINT')).toHaveLength(3)
    expect(res.body.data.created).toHaveLength(1)
    expect(res.body.data.rejected).toEqual([])
  })

  it('rejects the folio with a generic error after five collisions', async () => {
    const { res } = await call(commitDespachoImport, [makeRow(1)], { store: makeStore({ folioCollisions: 9 }) })
    expect(res.body.data.created).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: null, code: 'IMPORT_FAILED' }])
  })
})

describe('revalidation at commit', () => {
  it('rejects the whole folio when a box appeared after planning', async () => {
    const store = makeStore({
      onLock: (s) => s.scans.push({ codigo_caja: '12345672/1', validated_at: '2026-12-01T16:00:00Z', order_no: null }),
    })
    const { res } = await call(commitDespachoImport, [
      makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'A', orden_salida: 'ORD1' }),
    ], { store })
    expect(callsWith(store, 'INSERT INTO dispatch_folios')).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([
      { row: 1, field: null, code: 'GROUP_REJECTED' },
      { row: 2, field: 'codigo_caja', code: 'DUPLICATE_CROSS_FOLIO' },
    ])
  })

  it('rejects the folio when an order was taken or cancelled after planning', async () => {
    const store = makeStore({
      onLock: (s) => s.conflicts.push({ outbound_order_no: 'ORD1', reason: 'cancelled', folio_numero: null }),
    })
    const { res } = await call(commitDespachoImport, [makeRow(1)], { store })
    expect(callsWith(store, 'INSERT INTO dispatch_folios')).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: 'orden_salida', code: 'ORDER_CANCELLED' }])
  })

  it('M6: at commit, a por_destino folio may use an order that is in another folio, but not a cancelled one', async () => {
    const store = makeStore({ conflicts: [{ outbound_order_no: 'ORD1', reason: 'folio', folio_numero: 'DSP-OLD-01' }] })
    const allowed = await call(commitDespachoImport, [makeRow(1, { tipo: 'por_destino', destino: 'Norte' })], { store })
    expect(allowed.res.body.data.created).toHaveLength(1)
    const strict = await call(commitDespachoImport, [makeRow(2, { orden_salida: 'ORD1' })], { store })
    expect(strict.res.body.data.rejected[0].errors).toEqual([{ row: 2, field: 'orden_salida', code: 'ORDER_IN_ACTIVE_FOLIO' }])
    const cancelled = makeStore({ conflicts: [{ outbound_order_no: 'ORD3', reason: 'cancelled', folio_numero: null }] })
    const denied = await call(commitDespachoImport, [makeRow(3, { tipo: 'por_destino', destino: 'Norte' })], { store: cancelled })
    expect(denied.res.body.data.rejected[0].errors).toEqual([{ row: 3, field: 'orden_salida', code: 'ORDER_CANCELLED' }])
  })

  it('does not duplicate when the same request is sent twice at once', async () => {
    const store = makeStore()
    const rows = [makeRow(1), makeRow(2)]
    const [first, second] = await Promise.all([
      call(commitDespachoImport, rows, { store }),
      call(commitDespachoImport, rows, { store }),
    ])
    expect(callsWith(store, 'INSERT INTO dispatch_folios')).toHaveLength(2)
    expect(first.res.body.data.created.length + second.res.body.data.created.length).toBe(2)
    const codes = [...first.res.body.data.rejected, ...second.res.body.data.rejected].flatMap((g) => g.errors.map((e) => e.code))
    expect(codes.every((c) => ['ORDER_IN_ACTIVE_FOLIO', 'DUPLICATE_CROSS_FOLIO', 'DUPLICATE_ORDER_BOX', 'GROUP_REJECTED'].includes(c))).toBe(true)
  })

  it('does not duplicate when the same file is imported again later', async () => {
    const store = makeStore()
    const rows = [makeRow(1), makeRow(2)]
    await call(commitDespachoImport, rows, { store })
    const { res } = await call(commitDespachoImport, rows, { store })
    expect(res.body.data.created).toEqual([])
    expect(callsWith(store, 'INSERT INTO dispatch_folios')).toHaveLength(2)
  })

  it('compares the same-day rule with the date of the row, not with now', async () => {
    const store = makeStore({
      scans: [{ codigo_caja: '12345671/1', validated_at: '2026-11-20T16:00:00Z', order_no: 'OTHER' }],
    })
    const old = await call(commitDespachoImport, [makeRow(1, { fecha_hora: '2026-11-20 10:00' })], { store })
    expect(old.res.body.data.created).toEqual([])
    const other = await call(commitDespachoImport, [makeRow(1, { fecha_hora: '2026-11-21 10:00' })], { store })
    expect(other.res.body.data.created).toHaveLength(1)
  })
})

describe('plan limit (the capture blocks creating a folio when the month is at the limit)', () => {
  it('rejects the folio with PLAN_LIMIT_REACHED and writes nothing when the month is full at commit', async () => {
    const store = makeStore({ plan: { limit: 10, used: 0 }, onLock: (s) => { s.plan = { limit: 10, used: 10 } } })
    const { res } = await call(commitDespachoImport, [makeRow(1)], { store })
    expect(callsWith(store, 'INSERT INTO dispatch_folios')).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: null, code: 'PLAN_LIMIT_REACHED' }])
  })

  it('counts folios created by the same file against the limit', async () => {
    const store = makeStore({ plan: { limit: 10, used: 9 } })
    const { res } = await call(commitDespachoImport, [makeRow(1), makeRow(2)], { store })
    expect(res.body.data.created).toHaveLength(1)
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 2, field: null, code: 'PLAN_LIMIT_REACHED' }])
  })

  it('does not count the month without a limit', async () => {
    const { store } = await call(commitDespachoImport, [makeRow(1)])
    expect(callsWith(store, 'AS count FROM dispatch_folios')).toEqual([])
  })
})

describe('import timezone', () => {
  it.each([
    [undefined, '2026-12-01T16:00:00.000Z'],
    ['Marte/Olimpo', '2026-12-01T16:00:00.000Z'],
    ['Asia/Shanghai', '2026-12-01T02:00:00.000Z'],
  ])('converts fecha_hora with zona_horaria %j', async (zona_horaria, instant) => {
    const { store } = await call(commitDespachoImport, [makeRow(1)], { req: { fullUser: { zona_horaria } } })
    expect(callsWith(store, 'INSERT INTO dispatch_order_scans')[0].params[8]).toBe(instant)
  })
})

it('rejects a payload over 4 MB before making any SQL calls', async () => {
  const { res, store } = await call(commitDespachoImport, [makeRow(1)], { req: { headers: { 'content-length': '4194305' } } })
  expect(res.statusCode).toBe(413)
  expect(res.body.code).toBe('REQUEST_TOO_LARGE')
  expect(store.log).toHaveLength(0)
})

it('writes a 5000-row folio below the SQL parameter limit', async () => {
  const rows = Array.from({ length: 5000 }, (_, i) => makeRow(i + 1, { referencia: 'MAX' }))
  const { res, store } = await call(commitDespachoImport, rows)
  expect(res.body.data.created[0].rows).toBe(5000)
  expect(callsWith(store, 'INSERT INTO dispatch_order_scans')[0].params).toHaveLength(30003)
  expect(callsWith(store, 'INSERT INTO dispatch_folio_orders')[0].params).toHaveLength(15003)
})

it('rejects a folio whose scan operator is deactivated while waiting for the lock', async () => {
  const store = makeStore()
  const req = makeReq(store, { rows: [makeRow(1)] })
  const run = req.tTransaction
  req.tTransaction = (cb) => run((client) => cb({
    query: (sql, params) => sql.includes('FROM usuarios') ? Promise.resolve({ rows: [] }) : client.query(sql, params),
  }))
  const res = makeRes()
  await commitDespachoImport(req, res)
  expect(res.body.data.rejected[0]?.errors).toEqual([{ row: 1, field: 'operador', code: 'UNKNOWN_OPERATOR' }])
  expect(callsWith(store, 'INSERT INTO dispatch_folios')).toHaveLength(0)
})
