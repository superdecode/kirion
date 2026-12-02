import { vi, describe, it, expect, beforeEach } from 'vitest'
import {
  TENANT, makeRow, makeStore, makeReq, makeRes, call, callsWith, writes,
} from './helpers/dropscanImportFakes.js'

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

const { default: router, previewDropscanImport, commitDropscanImport } =
  await import('../modules/dropscan/routes/dropscanImport.routes.js')
const { auditLog } = await import('../shared/middleware/auth.js')
const { requirePermission } = await import('../shared/middleware/permissions.js')
const { tenantLockKey } = await import('../shared/utils/tenantLock.js')
const permissionCalls = [...requirePermission.mock.calls]

beforeEach(() => {
  auditLog.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('router', () => {
  it('exposes preview and commit only to the dropscan.tarimas eliminar level', () => {
    expect(router.stack.map((layer) => layer.route.path)).toEqual(['/preview', '/commit'])
    expect(permissionCalls).toContainEqual(['dropscan.tarimas', 'eliminar'])
    expect(permissionCalls).not.toContainEqual(['dropscan.escaneo', 'crear'])
  })
})

describe.each([['preview', previewDropscanImport], ['commit', commitDropscanImport]])('%s input validation', (_n, handler) => {
  it.each([
    ['missing', undefined, 'NO_ROWS'],
    ['empty', [], 'NO_ROWS'],
    ['too many', Array.from({ length: 5001 }, (_, i) => makeRow(i + 1)), 'TOO_MANY_ROWS'],
    ['object cell', [makeRow(1, { codigo_guia: { a: 1 } })], 'INVALID_ROWS'],
    ['NUL in a cell', [makeRow(1, { empresa: 'a\u0000b' })], 'INVALID_ROWS'],
    ['repeated row number', [makeRow(1), makeRow(2, { row: 1 })], 'INVALID_ROWS'],
    ['cell over the cap', [makeRow(1, { codigo_guia: 'x'.repeat(256) })], 'INVALID_ROWS'],
    ['referencia over the cap', [makeRow(1, { referencia: 'x'.repeat(256) })], 'INVALID_ROWS'],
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

describe('previewDropscanImport', () => {
  it('writes nothing and replaces record.tarimas with counts', async () => {
    const { res, store } = await call(previewDropscanImport, [
      makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'A' }), makeRow(3, { operador: 'no@x.com' }),
    ])
    expect(writes(store)).toEqual([])
    const { data } = res.body
    expect(data.summary).toEqual({ records: 1, groups: 1, rows: 2, rejectedRows: 1 })
    expect(data.guiasPerTarima).toBe(100)
    expect(data.planLimit).toEqual({ limit: null, used: 0 })
    const [valid, invalid] = data.groups
    expect(valid.record).toEqual({
      empresaId: 1, empresaName: 'Acme', canalId: 2, canalName: 'Mercado Libre',
      operatorId: 5, operatorName: 'Ana Lopez', guideCount: 2, tarimaCount: 1, tarimas: [{ guideCount: 2 }],
    })
    expect(invalid.errors).toEqual([{ row: 3, field: 'operador', code: 'UNKNOWN_OPERATOR' }])
  })

  it('shows the split when the group exceeds guias_por_tarima', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => makeRow(i + 1, { referencia: 'A' }))
    const { res } = await call(previewDropscanImport, rows, { store: makeStore({ parametros: { guias_por_tarima: 2 } }) })
    expect(res.body.data.groups[0].record.tarimas).toEqual([{ guideCount: 2 }, { guideCount: 2 }, { guideCount: 1 }])
    expect(res.body.data.summary.records).toBe(3)
  })

  it('caps guias_por_tarima at the 100 allowed by the table CHECK and falls back to 100', async () => {
    for (const [cfg, expected] of [[{ guias_por_tarima: 500 }, 100], [{ guias_por_tarima: 'x' }, 100], [null, 100], [{ guias_por_tarima: '7' }, 7]]) {
      const { res } = await call(previewDropscanImport, [makeRow(1)], { store: makeStore({ parametros: cfg }) })
      expect(res.body.data.guiasPerTarima).toBe(expected)
    }
  })

  it('filters every lookup by tenant, active users and active empresas/canales', async () => {
    const { store } = await call(previewDropscanImport, [makeRow(1)])
    for (const entry of store.log) {
      expect(entry.sql).toContain('$1')
      expect(entry.params[0]).toBe(TENANT)
    }
    const [users] = callsWith(store, 'FROM usuarios')
    expect(users.sql).toContain("estado = 'ACTIVO'")
    expect(users.params[1]).toEqual(['ana@x.com'])
    const [config] = store.log.filter((e) => e.sql.includes("'empresa'"))
    expect(config.sql).toContain("modulo = 'dropscan'")
    expect(config.sql).toContain('activo = true')
    expect(config.sql).toContain('tenant_id = $1')
  })

  it('reports codes already registered in any tarima, any day', async () => {
    const { res, store } = await call(previewDropscanImport, [makeRow(1, { codigo_guia: 'guia1' })], {
      store: makeStore({ committed: ['GUIA1'] }),
    })
    expect(res.body.data.groups[0].errors).toEqual([{ row: 1, field: 'codigo_guia', code: 'ALREADY_REGISTERED' }])
    const [lookup] = callsWith(store, 'SELECT DISTINCT codigo_guia')
    expect(lookup.sql).toContain('tenant_id = $1')
    expect(lookup.params[1]).toEqual(['GUIA1'])
  })

  it('reports the monthly plan usage', async () => {
    const store = makeStore({ plan: { guide_limit: 100, used_count: '40' } })
    const { res } = await call(previewDropscanImport, [makeRow(1)], { store })
    expect(res.body.data.planLimit).toEqual({ limit: 100, used: 40 })
  })
})

describe('commitDropscanImport', () => {
  it('writes a finalized tarima with the file operator, original times and the batch mark', async () => {
    const { res, store } = await call(commitDropscanImport, [
      makeRow(1, { referencia: 'A', peso_kg: '1,5', fecha_hora: '2026-12-01 10:05' }),
      makeRow(2, { referencia: 'A', fecha_hora: '2026-12-01 10:00' }),
      makeRow(3, { operador: 'no@x.com' }),
    ])
    const [tarima] = callsWith(store, 'INSERT INTO tarimas')
    expect(tarima.sql).toContain("'FINALIZADA'")
    expect(tarima.sql).not.toContain('CURRENT_TIMESTAMP')
    expect(tarima.sql).toContain("AT TIME ZONE 'UTC'")
    expect(tarima.params).toEqual([
      expect.stringMatching(/^TAR-\d{8}-001$/), 1, 2, 5, 2,
      '2026-12-01T16:00:00.000Z', '2026-12-01T16:05:00.000Z', 300, TENANT, 'batch-1', 'A',
    ])
    const [guias] = callsWith(store, 'INSERT INTO guias')
    expect(guias.sql).toContain("AT TIME ZONE 'UTC'")
    expect(guias.params).toEqual([
      'GUIA2', 'tarima-1', 1, 5, 'Ana Lopez', TENANT, null, '2026-12-01T16:00:00.000Z', 'batch-1',
      'GUIA1', 'tarima-1', 2, 5, 'Ana Lopez', TENANT, 1.5, '2026-12-01T16:05:00.000Z', 'batch-1',
    ])
    expect(res.body.data.batch_id).toBe('batch-1')
    expect(res.body.data.created).toEqual([{ reference: 'A', tarima_code: tarima.params[0], rows: 2 }])
    expect(res.body.data.rejected).toHaveLength(1)
    expect(res.body.data.rejected[0]).toMatchObject({ rowNumbers: [3], valid: false, record: null })
  })

  it('creates the batch as dropscan with every row pending, and audits start and end', async () => {
    const { store } = await call(commitDropscanImport, [makeRow(1), makeRow(2, { operador: 'no@x.com' })], {
      file_name: `  ${'x'.repeat(400)}  `,
    })
    const [batch] = callsWith(store, 'INSERT INTO import_batches')
    expect(batch.params).toEqual([TENANT, 'x'.repeat(255), 2, 99])
    expect(batch.sql).toContain("'dropscan'")
    expect(auditLog.mock.calls.map((c) => c.slice(1))).toEqual([
      ['DROPSCAN_IMPORT', 'import_batch', 'batch-1', { phase: 'started', file_name: 'x'.repeat(255), total_rows: 2 }],
      ['DROPSCAN_IMPORT', 'import_batch', 'batch-1', {
        phase: 'finished', file_name: 'x'.repeat(255), total_rows: 2, created_records: 1, created_rows: 1, rejected_rows: 1,
      }],
    ])
  })

  it('takes the tenant lock first, revalidates duplicates, then writes, counts and commits', async () => {
    const { store } = await call(commitDropscanImport, [makeRow(1)])
    const tx = store.log.filter((entry) => entry.via === 'tx')
    const start = tx.findIndex((entry) => entry.sql.includes('pg_advisory_xact_lock'))
    expect(tx[start - 1].sql).toBe('BEGIN')
    expect(tx[start].params).toEqual([tenantLockKey(TENANT, 'dropscan-tarima')])
    expect(tx[start + 1].sql).toContain('SELECT DISTINCT codigo_guia')
    expect(tx[start + 1].sql).toContain('tenant_id = $1')
    const order = ['guide_limit', 'MAX(CAST', 'INSERT INTO tarimas', 'INSERT INTO guias', 'UPDATE import_batches', 'COMMIT']
      .map((text) => tx.findIndex((entry, i) => i > start && entry.sql.includes(text)))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order.every((index) => index > start + 1)).toBe(true)
    expect(order[5]).toBe(tx.length - 1)
    expect(callsWith(store, 'UPDATE import_batches')[0].params).toEqual(['batch-1', TENANT, 1])
  })

  it('does not write sesiones_escaneo nor touch alertas', async () => {
    const { store } = await call(commitDropscanImport, [makeRow(1)])
    expect(writes(store).some((e) => /sesiones_escaneo|alertas_duplicados/.test(e.sql))).toBe(false)
  })

  it('splits a big group into tarimas, one transaction each with exact counters', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => makeRow(i + 1, { referencia: 'BIG', fecha_hora: `2026-12-01 10:0${i}` }))
    const { res, store } = await call(commitDropscanImport, rows, { store: makeStore({ parametros: { guias_por_tarima: 2 } }) })
    expect(res.body.data.created.map((c) => c.rows)).toEqual([2, 2, 1])
    expect(new Set(res.body.data.created.map((c) => c.tarima_code)).size).toBe(3)
    expect(res.body.data.created.map((c) => c.tarima_code.slice(-3))).toEqual(['001', '002', '003'])
    expect(callsWith(store, 'UPDATE import_batches').map((e) => e.params[2])).toEqual([2, 2, 1])
    const guias = callsWith(store, 'INSERT INTO guias').map((g) => g.params.filter((_, i) => i % 9 === 2))
    expect(guias).toEqual([[1, 2], [1, 2], [1]])
    expect(store.log.filter((e) => e.sql === 'COMMIT')).toHaveLength(4)
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ created_records: 3, created_rows: 5, rejected_rows: 0 })
  })

  it('retries the tarima code when a live capture took it (unique collision) using a savepoint', async () => {
    const { res, store } = await call(commitDropscanImport, [makeRow(1)], { store: makeStore({ codeCollisions: 2 }) })
    expect(callsWith(store, 'INSERT INTO tarimas')).toHaveLength(3)
    expect(callsWith(store, 'ROLLBACK TO SAVEPOINT')).toHaveLength(2)
    expect(res.body.data.created).toHaveLength(1)
    expect(res.body.data.rejected).toEqual([])
  })

  it('rejects the group with a generic error after five collisions', async () => {
    const { res } = await call(commitDropscanImport, [makeRow(1)], { store: makeStore({ codeCollisions: 9 }) })
    expect(res.body.data.created).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: null, code: 'IMPORT_FAILED' }])
  })

  it('rolls back only the failing group and keeps counts tied to committed tarimas', async () => {
    const store = makeStore({ failOn: (sql, params) => sql.includes('INSERT INTO guias') && params.includes('GUIA2') })
    const { res } = await call(commitDropscanImport, [makeRow(1), makeRow(2), makeRow(3)], { store })
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1', 'R3'])
    expect(res.body.data.rejected).toEqual([expect.objectContaining({
      reference: 'R2', valid: false, record: null, errors: [{ row: 2, field: null, code: 'IMPORT_FAILED' }],
    })])
    expect(callsWith(store, 'UPDATE import_batches').map((e) => e.params)).toEqual([['batch-1', TENANT, 1], ['batch-1', TENANT, 1]])
    expect(JSON.stringify(res.body)).not.toContain('secret_constraint')
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ created_rows: 2, rejected_rows: 1 })
  })

  it('returns 500 and imports nothing when the batch cannot be created', async () => {
    const store = makeStore({ failOn: (sql) => sql.includes('INSERT INTO import_batches') })
    const { res } = await call(commitDropscanImport, [makeRow(1)], { store })
    expect(res.statusCode).toBe(500)
    expect(callsWith(store, 'INSERT INTO tarimas')).toEqual([])
    expect(auditLog).not.toHaveBeenCalled()
  })
})

describe('duplicates at commit (the capture rule: any other tarima, no day limit)', () => {
  it('rejects only the rows whose code appeared after planning, with the whole group out', async () => {
    const store = makeStore()
    const req = makeReq(store, { rows: [makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'A' })] })
    const plain = req.tQuery
    req.tQuery = async (sql, params) => {
      const result = await plain(sql, params)
      if (sql.includes('SELECT DISTINCT codigo_guia')) store.guias.push('GUIA2')
      return result
    }
    const res = makeRes()
    await commitDropscanImport(req, res)
    expect(callsWith(store, 'INSERT INTO tarimas')).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([
      { row: 1, field: null, code: 'GROUP_REJECTED' },
      { row: 2, field: 'codigo_guia', code: 'ALREADY_REGISTERED' },
    ])
    expect(res.body.data.rejected[0].rowNumbers).toEqual([1, 2])
  })

  it('checks the whole group in the first tarima so a repeat in a later tarima writes nothing', async () => {
    const store = makeStore({ parametros: { guias_por_tarima: 2 } })
    const req = makeReq(store, { rows: [1, 2, 3, 4].map((n) => makeRow(n, { referencia: 'A', fecha_hora: `2026-12-01 10:0${n}` })) })
    const plain = req.tQuery
    req.tQuery = async (sql, params) => {
      const result = await plain(sql, params)
      if (sql.includes('SELECT DISTINCT codigo_guia')) store.guias.push('GUIA4')
      return result
    }
    const res = makeRes()
    await commitDropscanImport(req, res)
    expect(res.body.data.created).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([
      { row: 1, field: null, code: 'GROUP_REJECTED' },
      { row: 2, field: null, code: 'GROUP_REJECTED' },
      { row: 3, field: null, code: 'GROUP_REJECTED' },
      { row: 4, field: 'codigo_guia', code: 'ALREADY_REGISTERED' },
    ])
  })

  it('does not duplicate when the same request is sent twice at once', async () => {
    const store = makeStore()
    const rows = [makeRow(1), makeRow(2)]
    const [first, second] = await Promise.all([
      call(commitDropscanImport, rows, { store }),
      call(commitDropscanImport, rows, { store }),
    ])
    expect(callsWith(store, 'INSERT INTO tarimas')).toHaveLength(2)
    expect(first.res.body.data.created.length + second.res.body.data.created.length).toBe(2)
    const rejected = [...first.res.body.data.rejected, ...second.res.body.data.rejected]
    expect(rejected.flatMap((g) => g.errors).every((e) => e.code === 'ALREADY_REGISTERED')).toBe(true)
  })

  it('does not duplicate when the same file is imported again later', async () => {
    const store = makeStore()
    const rows = [makeRow(1), makeRow(2, { fecha_hora: '2026-12-01 08:00' })]
    await call(commitDropscanImport, rows, { store })
    const { res } = await call(commitDropscanImport, rows, { store })
    expect(res.body.data.created).toEqual([])
    expect(callsWith(store, 'INSERT INTO tarimas')).toHaveLength(2)
  })
})

describe('plan limit (the capture blocks a new session when the month is at the limit)', () => {
  it('rejects the group with PLAN_LIMIT_REACHED and writes nothing when the month is full', async () => {
    const store = makeStore({ plan: { guide_limit: 10, used_count: '10' } })
    const { res } = await call(commitDropscanImport, [makeRow(1)], { store })
    expect(callsWith(store, 'INSERT INTO tarimas')).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([{ row: 1, field: null, code: 'PLAN_LIMIT_REACHED' }])
  })

  it('allows a tarima while used is below the limit, like the capture does', async () => {
    const store = makeStore({ plan: { guide_limit: 10, used_count: '9' } })
    const { res } = await call(commitDropscanImport, [makeRow(1), makeRow(2)], { store })
    expect(res.body.data.created).toHaveLength(2)
  })
})

describe('import timezone', () => {
  it.each([
    [undefined, '2026-12-01T16:00:00.000Z'],
    ['Marte/Olimpo', '2026-12-01T16:00:00.000Z'],
    ['Asia/Shanghai', '2026-12-01T02:00:00.000Z'],
  ])('converts fecha_hora with zona_horaria %j', async (zona_horaria, instant) => {
    const { store } = await call(commitDropscanImport, [makeRow(1)], { req: { fullUser: { zona_horaria } } })
    expect(callsWith(store, 'INSERT INTO tarimas')[0].params[5]).toBe(instant)
  })
})
