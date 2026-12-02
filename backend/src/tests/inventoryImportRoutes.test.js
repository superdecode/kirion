import { vi, describe, it, expect, beforeEach } from 'vitest'
import {
  TENANT, makeRow, makeStore, makeReq, makeRes, call, callsWith, writes, storedScan,
} from './helpers/inventoryImportFakes.js'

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

const { default: router, previewInventoryImport, commitInventoryImport } = await import('../modules/wms/routes/inventoryImport.routes.js')
const { auditLog } = await import('../shared/middleware/auth.js')
const { requirePermission } = await import('../shared/middleware/permissions.js')
const { tenantLockKey } = await import('../modules/wms/utils/inventorySession.js')
const permissionCalls = [...requirePermission.mock.calls]

beforeEach(() => {
  auditLog.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('router', () => {
  it('exposes preview and commit only to the inventario.registros eliminar level', () => {
    const paths = router.stack.map((layer) => layer.route.path)
    expect(paths).toEqual(['/preview', '/commit'])
    expect(permissionCalls).toContainEqual(['inventario.registros', 'eliminar'])
    expect(permissionCalls).not.toContainEqual(['inventario.escaneo', 'crear'])
  })
})

describe.each([
  ['preview', previewInventoryImport],
  ['commit', commitInventoryImport],
])('%s input validation', (_name, handler) => {
  it.each([
    ['missing', undefined, 'NO_ROWS'],
    ['empty', [], 'NO_ROWS'],
    ['not an array', { row: 1 }, 'NO_ROWS'],
    ['too many', Array.from({ length: 5001 }, (_, i) => makeRow(i + 1)), 'TOO_MANY_ROWS'],
    ['null row', [null], 'INVALID_ROWS'],
    ['array row', [[1]], 'INVALID_ROWS'],
    ['object cell', [makeRow(1, { notas: { a: 1 } })], 'INVALID_ROWS'],
    ['array cell', [makeRow(1, { codigo: ['x'] })], 'INVALID_ROWS'],
    ['boolean cell', [makeRow(1, { notas: true })], 'INVALID_ROWS'],
    ['infinite cell', [makeRow(1, { notas: Infinity })], 'INVALID_ROWS'],
    ['NUL in a cell', [makeRow(1, { notas: 'a\u0000b' })], 'INVALID_ROWS'],
    ['missing row number', [makeRow(1, { row: null })], 'INVALID_ROWS'],
    ['text row number', [makeRow(1, { row: '1' })], 'INVALID_ROWS'],
    ['fractional row number', [makeRow(1, { row: 1.5 })], 'INVALID_ROWS'],
    ['repeated row number', [makeRow(1), makeRow(2, { row: 1 })], 'INVALID_ROWS'],
  ])('rejects %s with 400 and no database access', async (_case, rows, code) => {
    const { res, store } = await call(handler, rows)
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ success: false, error: code, code })
    expect(store.log).toEqual([])
  })

  it('rejects a request without body', async () => {
    const res = makeRes()
    await handler(makeReq(makeStore(), undefined), res)
    expect(res.body.code).toBe('NO_ROWS')
  })

  it('answers a generic 500 without leaking the database message', async () => {
    const { res } = await call(handler, [makeRow(1)], {
      req: { tQuery: async () => { throw new Error('relation "usuarios" is broken') } },
    })
    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ success: false, error: 'IMPORT_FAILED', code: 'IMPORT_FAILED' })
  })

})

describe('import timezone', () => {
  it.each([
    ['', '2026-04-05T16:00:00.000Z'],
    ['Marte/Olimpo', '2026-04-05T16:00:00.000Z'],
    [undefined, '2026-04-05T16:00:00.000Z'],
    ['Asia/Shanghai', '2026-04-05T02:00:00.000Z'],
  ])('converts scanned_at with zona_horaria %j', async (zona_horaria, instant) => {
    const { res, store } = await call(commitInventoryImport, [makeRow(1)], { req: { fullUser: { zona_horaria } } })
    expect(res.statusCode).toBe(200)
    const [scans] = callsWith(store, 'INSERT INTO inv_scans')
    expect(scans.params[11]).toBe(instant)
  })
})

describe('previewInventoryImport', () => {
  it('writes nothing and replaces record.scans with scanCount', async () => {
    const { res, store } = await call(previewInventoryImport, [
      makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'A' }), makeRow(3, { operador: 'no@x.com' }),
    ])
    expect(writes(store)).toEqual([])
    expect(res.body.success).toBe(true)
    expect(res.body.data.summary).toEqual({ records: 1, rows: 2, rejectedRows: 1 })
    const [valid, invalid] = res.body.data.groups
    expect(valid.record).toMatchObject({ scanType: 'unificado', operatorId: 5, scanCount: 2 })
    expect(valid.record).not.toHaveProperty('scans')
    expect(invalid.record).toBeNull()
    expect(invalid.errors).toEqual([{ row: 3, field: 'operador', code: 'UNKNOWN_OPERATOR' }])
  })

  it('filters every lookup by tenant, active operators and inventario locations', async () => {
    const { store } = await call(previewInventoryImport, [makeRow(1, { ubicacion_destino: 'a-01' })])
    expect(store.log).toHaveLength(3)
    for (const entry of store.log) {
      expect(entry.sql).toContain('tenant_id = $1')
      expect(entry.params[0]).toBe(TENANT)
    }
    const [users] = callsWith(store, 'FROM usuarios')
    expect(users.sql).toContain("estado = 'ACTIVO'")
    expect(users.sql).toContain('lower(email) = ANY($2::text[])')
    expect(users.params[1]).toEqual(['ana@x.com'])
    const [places] = callsWith(store, 'FROM dev_ubicaciones')
    expect(places.sql).toContain('activo = true')
    expect(places.sql).toContain("modulo_uso @> ARRAY['todos'] OR modulo_uso @> ARRAY['inventario']")
  })

  it('reports codes already registered', async () => {
    const { res } = await call(previewInventoryImport, [makeRow(1)], { store: makeStore({ committed: ['12345671/1'] }) })
    expect(res.body.data.groups[0].errors).toEqual([{ row: 1, field: 'codigo', code: 'ALREADY_REGISTERED' }])
  })
})

describe('commitInventoryImport', () => {
  it('saves only the valid group with the file operator and the batch mark', async () => {
    const { res, store } = await call(commitInventoryImport, [
      makeRow(1, { ubicacion_destino: 'A-01', notas: 'nota' }), makeRow(2, { operador: 'no@x.com' }),
    ])
    const sessions = callsWith(store, 'INSERT INTO inv_sessions')
    expect(sessions).toHaveLength(1)
    expect(sessions[0].sql).toContain("'saved'")
    expect(sessions[0].params).toEqual([
      TENANT, 5, 'unificado', '2026-04-05T16:00:00.000Z', '2026-04-05T16:00:00.000Z', 'nota', 7,
      'SEC-20260405M01', 'REC-1', 1, 1, 0, 0, 0, 'batch-1', 'R1',
    ])
    const [scans] = callsWith(store, 'INSERT INTO inv_scans')
    expect(scans.params).toEqual([
      'session-1', TENANT, '12345671/1', '12345671/1', null, false, 'ok', null, null, null,
      'PAL-20260405-01', '2026-04-05T16:00:00.000Z', 5,
    ])
    const [mark] = callsWith(store, 'UPDATE inv_scans')
    expect(mark.sql).toContain('tenant_id = $3')
    expect(mark.params).toEqual(['batch-1', 'session-1', TENANT])
    const [contribution] = callsWith(store, 'INSERT INTO inv_session_contributions')
    expect(contribution.params.slice(0, 3)).toEqual([TENANT, 'session-1', 5])

    expect(res.body.data.batch_id).toBe('batch-1')
    expect(res.body.data.created).toEqual([{ reference: 'R1', tarima_code: 'SEC-20260405M01', rows: 1 }])
    expect(res.body.data.rejected).toHaveLength(1)
    expect(res.body.data.rejected[0]).toMatchObject({
      reference: 'R2', rowNumbers: [2], valid: false, record: null,
      errors: [{ row: 2, field: 'operador', code: 'UNKNOWN_OPERATOR' }],
    })
  })

  it('creates the batch with every row pending and the importer, and audits it', async () => {
    const { store } = await call(commitInventoryImport, [makeRow(1), makeRow(2, { operador: 'no@x.com' })], {
      file_name: `  ${'x'.repeat(400)}  `,
    })
    const [batch] = callsWith(store, 'INSERT INTO import_batches')
    expect(batch.params).toEqual([TENANT, 'x'.repeat(255), 2, 99])
    expect(batch.sql).toContain("'inventario'")
    expect(auditLog.mock.calls.map((c) => c.slice(1))).toEqual([
      ['INVENTARIO_IMPORT', 'import_batch', 'batch-1', {
        phase: 'started', file_name: 'x'.repeat(255), total_rows: 2,
      }],
      ['INVENTARIO_IMPORT', 'import_batch', 'batch-1', {
        phase: 'finished', file_name: 'x'.repeat(255), total_rows: 2,
        created_records: 1, created_rows: 1, rejected_rows: 1,
      }],
    ])
  })

  it('audits the batch before writing the first group', async () => {
    const store = makeStore()
    auditLog.mockImplementationOnce(async () => { store.log.push({ sql: 'AUDIT', via: 'audit' }) })
    await call(commitInventoryImport, [makeRow(1)], { store })
    const position = (text) => store.log.findIndex((entry) => entry.sql.includes(text))
    expect(position('AUDIT')).toBeGreaterThan(position('INSERT INTO import_batches'))
    expect(position('AUDIT')).toBeLessThan(position('pg_advisory_xact_lock'))
  })

  it.each([123, '', undefined, 'a\u0000.xlsx'])('stores a null file name for %j', async (file_name) => {
    const res = makeRes()
    const store = makeStore()
    await commitInventoryImport(makeReq(store, { rows: [makeRow(1)], file_name }), res)
    expect(callsWith(store, 'INSERT INTO import_batches')[0].params[1]).toBeNull()
  })

  it('takes the tenant lock before revalidating codes, then writes and commits', async () => {
    const { store } = await call(commitInventoryImport, [makeRow(1)])
    const tx = store.log.filter((entry) => entry.via === 'tx')
    const start = tx.findIndex((entry) => entry.sql.includes('pg_advisory_xact_lock'))
    expect(tx[start - 1].sql).toBe('BEGIN')
    expect(tx[start].params).toEqual([tenantLockKey(TENANT, 'inventory-section')])
    expect(tx[start + 1].sql).toContain('FROM inv_scans')
    expect(tx[start + 1].sql).toContain('tenant_id = $1')
    const order = ['INSERT INTO inv_sessions', 'INSERT INTO inv_scans', 'UPDATE import_batches', 'COMMIT']
      .map((text) => tx.findIndex((entry, i) => i > start && entry.sql.includes(text)))
    expect(order.every((index) => index > start + 1)).toBe(true)
    expect(order[3]).toBe(tx.length - 1)
  })

  it('mirrors the capture route for clasificacion groups', async () => {
    const base = { referencia: 'C', tipo: 'clasificacion', notas: 'previa' }
    const { store } = await call(commitInventoryImport, [
      makeRow(1, { ...base, estado: 'bloqueado' }),
      makeRow(2, { ...base, estado: 'ok', fecha_hora: '2026-04-05 10:02' }),
      makeRow(3, { ...base, estado: 'bloqueado', fecha_hora: '2026-04-05 10:01' }),
    ])
    const [session] = callsWith(store, 'INSERT INTO inv_sessions')
    expect(JSON.parse(session.params[5])).toEqual({
      section_code: 'SEC-20260405M01',
      tarimas: { blocked: 'PAL-20260405-01', ok: 'PAL-20260405-02' },
      previous_notes: 'previa',
    })
    expect(session.params.slice(9, 14)).toEqual([3, 1, 2, 0, 120])
    const [scans] = callsWith(store, 'INSERT INTO inv_scans')
    expect([0, 1, 2].map((i) => scans.params[i * 13 + 10]))
      .toEqual(['PAL-20260405-01', 'PAL-20260405-02', 'PAL-20260405-01'])
  })

  it('dates the section code with the earliest scan of the group', async () => {
    const { store } = await call(commitInventoryImport, [
      makeRow(1, { referencia: 'A', fecha_hora: '2026-04-07 09:00' }),
      makeRow(2, { referencia: 'A', fecha_hora: '2026-04-05 23:30' }),
    ])
    expect(callsWith(store, 'INSERT INTO inv_sessions')[0].params[7]).toBe('SEC-20260405M01')
  })

  it('rolls back only the failing group and keeps counts tied to committed groups', async () => {
    const store = makeStore({
      failOn: (sql, params) => sql.includes('INSERT INTO inv_scans') && params.includes('12345672/1'),
    })
    const { res } = await call(commitInventoryImport, [makeRow(1), makeRow(2), makeRow(3)], { store })
    // La primera transaccion es la del lote.
    expect(store.log.filter((e) => ['COMMIT', 'ROLLBACK'].includes(e.sql)).map((e) => e.sql))
      .toEqual(['COMMIT', 'COMMIT', 'ROLLBACK', 'COMMIT'])
    expect(callsWith(store, 'UPDATE import_batches').map((e) => e.params))
      .toEqual([['batch-1', TENANT, 1], ['batch-1', TENANT, 1]])
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1', 'R3'])
    expect(res.body.data.rejected).toEqual([expect.objectContaining({
      reference: 'R2', valid: false, record: null,
      errors: [{ row: 2, field: null, code: 'IMPORT_FAILED' }],
    })])
    expect(JSON.stringify(res.body)).not.toContain('secret_constraint')
    expect(console.error).toHaveBeenCalled()
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ created_rows: 2, rejected_rows: 1 })
  })

  it('does not duplicate when the same request is sent twice at once', async () => {
    const store = makeStore()
    const rows = [makeRow(1), makeRow(2)]
    const [first, second] = await Promise.all([
      call(commitInventoryImport, rows, { store }),
      call(commitInventoryImport, rows, { store }),
    ])
    expect(callsWith(store, 'INSERT INTO inv_sessions')).toHaveLength(2)
    expect(first.res.body.data.created.length + second.res.body.data.created.length).toBe(2)
    const rejected = [...first.res.body.data.rejected, ...second.res.body.data.rejected]
    expect(rejected.flatMap((g) => g.errors)).toEqual([
      { row: 1, field: 'codigo', code: 'ALREADY_REGISTERED' },
      { row: 2, field: 'codigo', code: 'ALREADY_REGISTERED' },
    ])
    expect(rejected.every((g) => g.valid === false && g.record === null)).toBe(true)
  })

  it('rejects at commit only the rows whose code appeared after planning', async () => {
    const store = makeStore()
    const req = makeReq(store, { rows: [makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'A' })] })
    const plain = req.tQuery
    // El codigo se confirma entre la planeacion y la transaccion del grupo.
    req.tQuery = async (sql, params) => {
      const result = await plain(sql, params)
      if (sql.includes('FROM inv_scans')) store.scans.push(storedScan('12345672/1'))
      return result
    }
    const res = makeRes()
    await commitInventoryImport(req, res)
    expect(callsWith(store, 'INSERT INTO inv_sessions')).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([
      { row: 1, field: null, code: 'GROUP_REJECTED' },
      { row: 2, field: 'codigo', code: 'ALREADY_REGISTERED' },
    ])
    expect(res.body.data.rejected[0].rowNumbers).toEqual([1, 2])
  })

  it('returns 500 and imports nothing when the batch cannot be created', async () => {
    const store = makeStore({ failOn: (sql) => sql.includes('INSERT INTO import_batches') })
    const { res } = await call(commitInventoryImport, [makeRow(1)], { store })
    expect(res.statusCode).toBe(500)
    expect(res.body.code).toBe('IMPORT_FAILED')
    expect(callsWith(store, 'INSERT INTO inv_sessions')).toEqual([])
    expect(auditLog).not.toHaveBeenCalled()
  })
})

describe('registered codes are compared within the same local day', () => {
  const preview = (rows, committed) =>
    call(previewInventoryImport, rows, { store: makeStore({ committed }) })

  it('allows a code that was registered on another day', async () => {
    const { res } = await preview([makeRow(1)], [{ normalized_code: '12345671/1', day: '2026-04-04' }])
    expect(res.body.data.groups[0].valid).toBe(true)
  })

  it('rejects a code already stored as secondary code that day', async () => {
    const { res } = await preview([makeRow(1)], [{ normalized_code: '99999999/1', code2: '12345671/1' }])
    expect(res.body.data.groups[0].errors).toEqual([{ row: 1, field: 'codigo', code: 'ALREADY_REGISTERED' }])
  })

  it('rejects a secondary code already registered that day', async () => {
    const { res } = await preview([makeRow(1, { codigo_2: 'LBL-77' })], [{ normalized_code: '99999999/1', code2: 'LBL-77' }])
    expect(res.body.data.groups[0].errors).toEqual([{ row: 1, field: 'codigo_2', code: 'ALREADY_REGISTERED' }])
  })

  it('asks the database with the tenant, both codes and the local day of each row', async () => {
    const { store } = await preview([makeRow(1, { codigo_2: 'LBL-77', fecha_hora: '2026-04-05 23:30' })], [])
    const [query] = callsWith(store, 'FROM inv_scans')
    expect(query.sql).toContain("AT TIME ZONE 'America/Mexico_City'")
    expect(query.sql).toContain('tenant_id = $1')
    expect(query.params[1]).toEqual(expect.arrayContaining(['12345671/1', 'LBL-77']))
    expect(query.params[2]).toEqual(['2026-04-05'])
  })

  it('does not duplicate when the same file is imported again later', async () => {
    const store = makeStore()
    const rows = [makeRow(1), makeRow(2, { fecha_hora: '2026-04-06 08:00' })]
    await call(commitInventoryImport, rows, { store })
    const { res } = await call(commitInventoryImport, rows, { store })
    expect(res.body.data.created).toEqual([])
    expect(callsWith(store, 'INSERT INTO inv_sessions')).toHaveLength(2)
  })
})
