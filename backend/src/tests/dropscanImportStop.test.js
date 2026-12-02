import { vi, describe, it, expect, beforeEach } from 'vitest'
import { makeRow, makeStore, makeReq, makeRes, callsWith } from './helpers/dropscanImportFakes.js'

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

const { commitDropscanImport, createCommitHandler } = await import('../modules/dropscan/routes/dropscanImport.routes.js')
const { auditLog } = await import('../shared/middleware/auth.js')

beforeEach(() => {
  auditLog.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const notProcessed = (row) => ({ row, field: null, code: 'NOT_PROCESSED' })

// Cada tarima confirmada avanza el reloj falso.
async function commitWithClock(rows, { msPerTarima, budgetMs, store = makeStore() }) {
  let time = 1000
  const req = makeReq(store, { rows, file_name: 'a.csv' })
  const run = req.tTransaction
  req.tTransaction = async (cb) => {
    const result = await run(cb)
    if (store.log.some((e) => e.sql.includes('pg_advisory_xact_lock'))) time += msPerTarima
    return result
  }
  const res = makeRes()
  await createCommitHandler({ clock: () => time, ...(budgetMs ? { budgetMs } : {}) })(req, res)
  return { res, store }
}

describe('commit stop conditions', () => {
  it('starts no more groups once the time budget is spent', async () => {
    const rows = [makeRow(1), makeRow(2), makeRow(3, { operador: 'no@x.com' }), makeRow(4)]
    const { res, store } = await commitWithClock(rows, { msPerTarima: 60, budgetMs: 100 })
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1', 'R2'])
    expect(callsWith(store, 'UPDATE import_batches')).toHaveLength(2)
    expect(res.body.data.rejected.map((g) => [g.reference, g.errors])).toEqual([
      ['R3', [{ row: 3, field: 'operador', code: 'UNKNOWN_OPERATOR' }]],
      ['R4', [notProcessed(4)]],
    ])
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ phase: 'finished', created_rows: 2, rejected_rows: 2 })
  })

  it('stops inside a group between tarimas and reports the rest as NOT_PROCESSED', async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => makeRow(n, { referencia: 'A', fecha_hora: `2026-12-01 10:0${n}` }))
    const { res } = await commitWithClock(rows, {
      msPerTarima: 60, budgetMs: 100, store: makeStore({ parametros: { guias_por_tarima: 2 } }),
    })
    expect(res.body.data.created.map((c) => c.rows)).toEqual([2, 2])
    expect(res.body.data.rejected).toHaveLength(1)
    expect(res.body.data.rejected[0].rowNumbers).toEqual([5])
    expect(res.body.data.rejected[0].errors).toEqual([notProcessed(5)])
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ created_rows: 4, rejected_rows: 1 })
  })

  it('counts planning time against the budget', async () => {
    let time = 0
    const store = makeStore()
    const req = makeReq(store, { rows: [makeRow(1)] })
    const plain = req.tQuery
    req.tQuery = async (sql, params) => { time += 40000; return plain(sql, params) }
    const res = makeRes()
    await createCommitHandler({ clock: () => time })(req, res)
    expect(callsWith(store, 'pg_advisory_xact_lock')).toEqual([])
    expect(res.body.data.rejected[0].errors).toEqual([notProcessed(1)])
  })

  it('keeps committed tarimas as created when a later tarima of the group fails', async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => makeRow(n, { referencia: 'A', fecha_hora: `2026-12-01 10:0${n}` }))
    const store = makeStore({
      parametros: { guias_por_tarima: 2 },
      failOn: (sql, params) => sql.includes('INSERT INTO guias') && params.includes('GUIA3'),
    })
    const { res } = await commitWithClock(rows, { msPerTarima: 1, store })
    expect(res.body.data.created.map((c) => c.rows)).toEqual([2])
    expect(res.body.data.rejected[0].rowNumbers).toEqual([3, 4, 5])
    expect(res.body.data.rejected[0].errors.map((e) => e.code)).toEqual(['IMPORT_FAILED', 'IMPORT_FAILED', 'IMPORT_FAILED'])
    expect(callsWith(store, 'UPDATE import_batches')).toHaveLength(1)
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ created_rows: 2, rejected_rows: 3 })
    expect(JSON.stringify(res.body)).not.toContain('secret_constraint')
  })

  it('stops after the database becomes unavailable', async () => {
    const store = makeStore()
    const req = makeReq(store, { rows: [makeRow(1), makeRow(2), makeRow(3), makeRow(4)] })
    const run = req.tTransaction
    let transactions = 0
    req.tTransaction = async (cb) => {
      transactions += 1
      // 1 es el lote; la 3 es el segundo grupo.
      if (transactions === 3) throw Object.assign(new Error('socket secreto'), { code: 'ECONNRESET' })
      return run(cb)
    }
    const res = makeRes()
    await commitDropscanImport(req, res)
    expect(transactions).toBe(3)
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1'])
    expect(res.body.data.rejected.map((g) => g.errors)).toEqual([
      [{ row: 2, field: null, code: 'IMPORT_FAILED' }], [notProcessed(3)], [notProcessed(4)],
    ])
    expect(JSON.stringify(res.body)).not.toContain('secreto')
  })
})
