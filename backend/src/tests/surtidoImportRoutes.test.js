import { vi, describe, it, expect, beforeEach } from 'vitest'
import {
  TENANT, makeRow, makeOrder, makeStore, makeReq, makeRes, call, callsWith, writes,
} from './helpers/surtidoImportFakes.js'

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

const { default: router, previewSurtidoImport, commitSurtidoImport } =
  await import('../modules/wms/routes/surtidoImport.routes.js')
const { auditLog } = await import('../shared/middleware/auth.js')
const { requirePermission } = await import('../shared/middleware/permissions.js')
const { tenantLockKey } = await import('../shared/utils/tenantLock.js')
const permissionCalls = [...requirePermission.mock.calls]

beforeEach(() => {
  auditLog.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('router', () => {
  it('exposes preview and commit only to the surtido.registros eliminar level', () => {
    expect(router.stack.map((layer) => layer.route.path)).toEqual(['/preview', '/commit'])
    expect(permissionCalls).toEqual([['surtido.registros', 'eliminar']])
  })
})

describe.each([['preview', previewSurtidoImport], ['commit', commitSurtidoImport]])('%s input validation', (_n, handler) => {
  it.each([
    ['missing rows', undefined, [makeOrder('ORD1')], 'NO_ROWS'],
    ['too many', Array.from({ length: 5001 }, (_, i) => makeRow(i + 1)), [makeOrder('ORD1')], 'TOO_MANY_ROWS'],
    ['cell over the cap', [makeRow(1, { codigo_caja: 'x'.repeat(256) })], [makeOrder('ORD1')], 'INVALID_ROWS'],
    ['notas over 1000', [makeRow(1, { notas: 'n'.repeat(1001) })], [makeOrder('ORD1')], 'INVALID_ROWS'],
    ['missing orders block', [makeRow(1)], null, 'INVALID_ORDERS'],
    ['bad orders block', [makeRow(1)], [makeOrder('ORD1', { expected_boxes: 'x' })], 'INVALID_ORDERS'],
  ])('rejects %s with 400 and no database access', async (_case, rows, orders, code) => {
    const { res, store } = await call(handler, rows, { orders })
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ success: false, error: code, code })
    expect(store.log).toEqual([])
  })

  it('rejects a request larger than 4 MB with 413 before reading anything', async () => {
    const { res, store } = await call(handler, [makeRow(1)], { req: { headers: { 'content-length': String(4 * 1024 * 1024 + 1) } } })
    expect(res.statusCode).toBe(413)
    expect(res.body).toEqual({ success: false, error: 'REQUEST_TOO_LARGE', code: 'REQUEST_TOO_LARGE' })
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

describe('previewSurtidoImport', () => {
  it('writes nothing and drops events and snapshot from the groups', async () => {
    const { res, store } = await call(previewSurtidoImport, [
      makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'A', cantidad: 2 }), makeRow(3, { operador: 'no@x.com', orden_salida: 'ORD2' }),
    ], { orders: [makeOrder('ORD1'), makeOrder('ORD2')] })
    expect(writes(store)).toEqual([])
    const { data } = res.body
    expect(data.summary).toMatchObject({ records: 1, groups: 1, rows: 2, rejectedRows: 1 })
    expect(data.planLimit).toEqual({ limit: null, used: 0 })
    expect(data.groups[0].record).toEqual({
      orderNo: 'ORD1', sessionExists: false, operatorId: 5, operatorName: 'Ana Lopez',
      startedAt: '2026-12-01T16:00:00.000Z', rowCount: 2, unitCount: 3, totalExpected: 4, alreadyScanned: 0, willComplete: false,
    })
    expect(data.groups[1].errors).toEqual([{ row: 3, field: 'operador', code: 'UNKNOWN_OPERATOR' }])
  })

  it('filters every lookup by tenant', async () => {
    const { store } = await call(previewSurtidoImport, [makeRow(1)])
    for (const entry of store.log) {
      expect(entry.sql).toContain('$1')
      expect(entry.params[0]).toBe(TENANT)
    }
    expect(callsWith(store, 'FROM usuarios')[0].sql).toContain("estado = 'ACTIVO'")
  })

  it('reads existing sessions and rejects boxes already validated', async () => {
    const store = makeStore({
      sessions: [{ id: 's1', outbound_order_no: 'ORD1', status: 'open', total_expected: 4, total_scanned: 1, expected_boxes: [] }],
      okEvents: [{ session_id: 's1', box_key: '111111111', n: 1 }],
    })
    const { res } = await call(previewSurtidoImport, [makeRow(1), makeRow(2)], { store })
    expect(res.body.data.groups[0].errors).toEqual([{ row: 1, field: 'codigo_caja', code: 'ALREADY_VALIDATED' }])
  })

  it('shows plan usage and rejects the excess orders', async () => {
    const store = makeStore({ plan: { limit: 10, used: '9' } })
    const orders = [makeOrder('ORD1'), makeOrder('ORD2')]
    const { res } = await call(previewSurtidoImport, [makeRow(1), makeRow(2, { orden_salida: 'ORD2' })], { store, orders })
    expect(res.body.data.planLimit).toEqual({ limit: 10, used: 9, remaining: 1, requested: 2, rejected: 1 })
    expect(res.body.data.groups[1].errors).toEqual([{ row: 2, field: null, code: 'PLAN_LIMIT_REACHED' }])
  })

  it('does not count the month when the plan has no limit', async () => {
    const { store } = await call(previewSurtidoImport, [makeRow(1)])
    expect(callsWith(store, 'COUNT(*) FROM pick_order_tracking')).toEqual([])
  })
})

describe('commitSurtidoImport new session', () => {
  const rows = [
    makeRow(1, { referencia: 'A', fecha_hora: '2026-12-01 10:05', operador: 'luis@x.com', tarima_ref: 'T1', ubicacion: 'P-1', notas: 'ok' }),
    makeRow(2, { referencia: 'A', fecha_hora: '2026-12-01 10:00', cantidad: 2 }),
    makeRow(3, { operador: 'no@x.com', orden_salida: 'ORD1' }),
  ]

  it('creates an open session with the first event data and the batch mark', async () => {
    const { res, store } = await call(commitSurtidoImport, rows)
    const [insert] = callsWith(store, 'INSERT INTO pick_sessions')
    expect(insert.sql).toContain("'open'")
    expect(insert.params).toEqual([
      TENANT, 'ORD1', 'T-ORD1', 5, 4, '2026-12-01T16:00:00.000Z', 'ok', 'Destino SA', 'TR-1', 'Canal', '2026-12-01 09:00',
      JSON.stringify([
        { canonical: '111111111', codes: ['111111111'], quantity: 1 },
        { canonical: '111111112', codes: ['111111112'], quantity: 2 },
        { canonical: '111111113', codes: ['111111113'], quantity: 1 },
      ]),
      'batch-1', 'A',
    ])
    expect(res.body.data.batch_id).toBe('batch-1')
  })

  it('writes events with original date, operator, canonical box, quantity, location and tarima', async () => {
    const { store } = await call(commitSurtidoImport, rows)
    const [events] = callsWith(store, 'INSERT INTO pick_events')
    expect(events.sql).toContain("'ok'")
    expect(events.params).toEqual([
      'session-1', TENANT, 'batch-1',
      '11111111/2', '11111111/2', '111111112', 2, null, 5, null, '2026-12-01T16:00:00.000Z',
      '11111111/1', '11111111/1', '111111111', 1, 'P-1', 6, 'T1', '2026-12-01T16:05:00.000Z',
    ])
  })

  it('marks boxes validada with the capture variants and leaves existing ones alone', async () => {
    const { store } = await call(commitSurtidoImport, rows)
    const [status] = callsWith(store, 'INSERT INTO pick_box_status')
    expect(status.sql).toContain("'validada'")
    expect(status.sql).toContain('ON CONFLICT (tenant_id, outbound_order_no, box_code) DO NOTHING')
    expect(status.params).toEqual([
      TENANT, 'ORD1',
      '11111111/2', 'ana@x.com', '11111111-2', 'ana@x.com',
      '11111111/1', 'luis@x.com', '11111111-1', 'luis@x.com',
    ])
  })

  it('upserts the tracking snapshot, refreshes totals and reports the created session', async () => {
    const { res, store } = await call(commitSurtidoImport, rows)
    const [snapshot] = callsWith(store, 'INSERT INTO pick_order_tracking').filter((c) => !c.sql.includes('validation_completed_at'))
    expect(snapshot.params.slice(0, 3)).toEqual([TENANT, 'ORD1', 'T-ORD1'])
    expect(callsWith(store, 'UPDATE pick_sessions').length).toBeGreaterThanOrEqual(3)
    expect(res.body.data.created).toEqual([{
      reference: 'A', outbound_order_no: 'ORD1', session_id: 'session-1', session_created: true, status: 'open', rows: 2,
    }])
    expect(res.body.data.rejected[0]).toMatchObject({ rowNumbers: [3], valid: false, record: null })
  })

  it('counts the batch with the exact rows written, in the same transaction', async () => {
    const { store } = await call(commitSurtidoImport, rows)
    const [count] = callsWith(store, 'UPDATE import_batches').filter((c) => c.sql.includes('created_count + $3'))
    expect(count.params).toEqual(['batch-1', TENANT, 2])
    const begin = store.log.findIndex((e, i) => e.sql === 'BEGIN' && store.log[i + 1]?.sql.includes('pg_advisory'))
    expect(begin).toBeGreaterThan(-1)
  })

  it('takes the tenant advisory lock first inside each order transaction', async () => {
    const { store } = await call(commitSurtidoImport, rows)
    const [lock] = callsWith(store, 'pg_advisory_xact_lock')
    expect(lock.params).toEqual([tenantLockKey(TENANT, 'surtido-import')])
  })

  it('completes the order at the date of its last event when everything is validated', async () => {
    const all = [makeRow(1), makeRow(2, { cantidad: 2 }), makeRow(3)]
    const { res, store } = await call(commitSurtidoImport, all)
    const complete = callsWith(store, 'validation_completed_at')
    expect(complete).toHaveLength(1)
    expect(complete[0].params).toEqual([TENANT, 'ORD1', 'T-ORD1', new Date('2026-12-01T17:00:00Z'), 'Ana Lopez'])
    const done = callsWith(store, "SET status = 'complete'")
    expect(done).toHaveLength(1)
    expect(done[0].params).toEqual(['s' + 'ession-1', TENANT, new Date('2026-12-01T17:00:00Z')])
    expect(res.body.data.created[0].status).toBe('complete')
  })

  it('writes the audit trail around the groups and per session', async () => {
    await call(commitSurtidoImport, rows)
    expect(auditLog.mock.calls.map((c) => c[1])).toEqual(['SURTIDO_IMPORT', 'SURTIDO_SESSION_IMPORT', 'SURTIDO_IMPORT'])
    expect(auditLog.mock.calls[1][4]).toMatchObject({ outbound_order_no: 'ORD1', imported: true, import_batch_id: 'batch-1', session_created: true })
  })
})

describe('commitSurtidoImport existing session', () => {
  const session = { id: 's1', outbound_order_no: 'ORD1', status: 'open', total_expected: 4, total_scanned: 1, notes: 'previa', expected_boxes: [] }
  const okEvents = [{ session_id: 's1', box_key: '111111111', n: 1 }]

  it('appends only the missing boxes to the existing session without touching its batch mark', async () => {
    const store = makeStore({ sessions: [session], okEvents, tracking: [{ outbound_order_no: 'ORD1', status: 'assigned' }] })
    const { res } = await call(commitSurtidoImport, [makeRow(2, { notas: 'nueva' })], { store })
    expect(callsWith(store, 'INSERT INTO pick_sessions')).toEqual([])
    const [events] = callsWith(store, 'INSERT INTO pick_events')
    expect(events.params.slice(0, 3)).toEqual(['s1', TENANT, 'batch-1'])
    const [adopt] = callsWith(store, 'GREATEST(COALESCE(total_expected')
    expect(adopt.sql).not.toContain('import_batch_id')
    expect(adopt.params).toContain('previa | nueva')
    expect(res.body.data.created[0]).toMatchObject({ session_id: 's1', session_created: false, rows: 1 })
  })

  it('rejects the group when a box was validated after the preview', async () => {
    const store = makeStore({ sessions: [session], okEvents })
    const { res } = await call(commitSurtidoImport, [makeRow(1)], { store })
    expect(writes(store).filter((w) => /pick_events|pick_sessions/.test(w.sql))).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: 'codigo_caja', code: 'ALREADY_VALIDATED' }])
  })

  it('rejects the group when the tracking was cancelled after the preview', async () => {
    const store = makeStore({ tracking: [{ outbound_order_no: 'ORD1', status: 'cancelled' }], onLock: null })
    const req = makeReq(store, { rows: [makeRow(1)], orders: [makeOrder('ORD1')] })
    const original = req.tQuery
    req.tQuery = vi.fn(async (sql, params) => (sql.includes('FROM pick_order_tracking WHERE') ? { rows: [] } : original(sql, params)))
    const res = makeRes()
    await commitSurtidoImport(req, res)
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: 'orden_salida', code: 'ORDER_CANCELLED' }])
    expect(callsWith(store, 'INSERT INTO pick_events')).toEqual([])
  })

  it('a second group of another reference sees what the first one committed', async () => {
    const { res } = await call(commitSurtidoImport, [makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'B' })])
    expect(res.body.data.created).toHaveLength(1)
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 2, field: 'orden_salida', code: 'ORDER_IN_OTHER_GROUP' }])
  })
})

describe('plan limit inside the transaction', () => {
  it('rejects a new order when concurrent captures used the allowance after the preview', async () => {
    const store = makeStore({ plan: { limit: 3, used: 3 } })
    const req = makeReq(store, { rows: [makeRow(1)], orders: [makeOrder('ORD1')] })
    const original = req.tQuery
    req.tQuery = vi.fn(async (sql, params) => (sql.includes('COUNT(*)') ? { rows: [{ count: '0' }] } : original(sql, params)))
    const res = makeRes()
    await commitSurtidoImport(req, res)
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: null, code: 'PLAN_LIMIT_REACHED' }])
    expect(callsWith(store, 'INSERT INTO pick_sessions')).toEqual([])
    expect(callsWith(store, 'FOR UPDATE OF t')).toHaveLength(1)
  })
})

describe('failures', () => {
  it('rejects the group generically and keeps the database message out of the response', async () => {
    const store = makeStore({ failOn: (sql) => sql.includes('INSERT INTO pick_events') })
    const { res } = await call(commitSurtidoImport, [makeRow(1)], { store })
    expect(res.body.data.created).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: null, code: 'IMPORT_FAILED' }])
    expect(JSON.stringify(res.body)).not.toContain('secret_constraint')
    expect(store.sessions).toHaveLength(0)
  })
})

it('rejects a group if its original operator is deactivated after the read', async () => {
  const store = makeStore()
  const req = makeReq(store, { rows: [makeRow(1)], orders: [makeOrder('ORD1')] })
  const run = req.tTransaction
  req.tTransaction = (cb) => run((client) => cb({
    query: (sql, params) => sql.includes('FROM usuarios') ? Promise.resolve({ rows: [] }) : client.query(sql, params),
  }))
  const res = makeRes()
  await commitSurtidoImport(req, res)
  expect(res.body.data.rejected[0]?.errors).toEqual([{ row: 1, field: 'operador', code: 'UNKNOWN_OPERATOR' }])
  expect(callsWith(store, 'INSERT INTO pick_sessions')).toHaveLength(0)
})

it('keeps the start date of an existing capture when appending historical boxes', async () => {
  const store = makeStore({ sessions: [{ id: 's1', outbound_order_no: 'ORD1', status: 'open', total_expected: 4, expected_boxes: [] }] })
  const { res } = await call(commitSurtidoImport, [makeRow(1)], { store })
  expect(res.body.data.created[0].session_id).toBe('s1')
  expect(callsWith(store, 'UPDATE pick_sessions').some(({ sql }) => /started_at\s*=/.test(sql))).toBe(false)
})

it('writes 5000 boxes in one order without exceeding the SQL parameter limit', async () => {
  const codes = Array.from({ length: 5000 }, (_, index) => `${12000000 + index}/1`)
  const rows = codes.map((codigo_caja, index) => makeRow(index + 1, { codigo_caja }))
  const expected_boxes = codes.map((canonical) => ({ canonical, codes: [canonical], quantity: 1 }))
  const { res, store } = await call(commitSurtidoImport, rows, {
    orders: [makeOrder('ORD1', { expected_boxes, total_expected: 5000 })],
  })
  expect(res.body.data.created[0]).toMatchObject({ rows: 5000, status: 'complete' })
  expect(callsWith(store, 'INSERT INTO pick_events')[0].params).toHaveLength(40003)
  expect(callsWith(store, 'INSERT INTO pick_box_status')[0].params).toHaveLength(20002)
})

it('rechecks tracking if capture creates a cancellation while the importer waits for the quota lock', async () => {
  const store = makeStore()
  const req = makeReq(store, { rows: [makeRow(1)], orders: [makeOrder('ORD1')] })
  const run = req.tTransaction
  req.tTransaction = (cb) => run((client) => cb({
    query: (sql, params) => {
      if (sql.includes('FOR UPDATE OF t')) store.tracking.push({ outbound_order_no: 'ORD1', status: 'cancelled' })
      return client.query(sql, params)
    },
  }))
  const res = makeRes()
  await commitSurtidoImport(req, res)
  expect(res.body.data.rejected[0]?.errors).toEqual([{ row: 1, field: 'orden_salida', code: 'ORDER_CANCELLED' }])
  expect(callsWith(store, 'INSERT INTO pick_sessions')).toHaveLength(0)
})
