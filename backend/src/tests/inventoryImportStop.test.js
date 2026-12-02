import { vi, describe, it, expect, beforeEach } from 'vitest'
import { makeRow, makeStore, makeReq, makeRes, callsWith } from './helpers/inventoryImportFakes.js'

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

const { commitInventoryImport, createCommitHandler } = await import('../modules/wms/routes/inventoryImport.routes.js')
const { auditLog } = await import('../shared/middleware/auth.js')

beforeEach(() => {
  auditLog.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('commit stop conditions', () => {
  const notProcessed = (row) => ({ row, field: null, code: 'NOT_PROCESSED' })

  // Cada grupo confirmado avanza el reloj falso.
  async function commitWithClock(rows, { msPerGroup, budgetMs, store = makeStore() }) {
    let time = 1000
    const req = makeReq(store, { rows, file_name: 'a.csv' })
    const run = req.tTransaction
    req.tTransaction = async (cb) => {
      const result = await run(cb)
      if (store.log.some((e) => e.sql.includes('pg_advisory_xact_lock'))) time += msPerGroup
      return result
    }
    const res = makeRes()
    await createCommitHandler({ clock: () => time, ...(budgetMs ? { budgetMs } : {}) })(req, res)
    return { res, store }
  }

  it('starts no more groups once the time budget is spent', async () => {
    const rows = [makeRow(1), makeRow(2), makeRow(3, { operador: 'no@x.com' }), makeRow(4)]
    const { res, store } = await commitWithClock(rows, { msPerGroup: 60, budgetMs: 100 })
    expect(res.statusCode).toBe(200)
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1', 'R2'])
    expect(callsWith(store, 'pg_advisory_xact_lock')).toHaveLength(2)
    expect(callsWith(store, 'UPDATE import_batches')).toHaveLength(2)
    expect(res.body.data.rejected.map((g) => [g.reference, g.errors, g.valid, g.record])).toEqual([
      ['R3', [{ row: 3, field: 'operador', code: 'UNKNOWN_OPERATOR' }], false, null],
      ['R4', [notProcessed(4)], false, null],
    ])
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ phase: 'finished', created_rows: 2, rejected_rows: 2 })
  })

  it('uses a 90 second budget by default', async () => {
    const rows = [makeRow(1), makeRow(2), makeRow(3)]
    const { res } = await commitWithClock(rows, { msPerGroup: 45000 })
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1', 'R2'])
    expect(res.body.data.rejected.flatMap((g) => g.errors)).toEqual([notProcessed(3)])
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
    await commitInventoryImport(req, res)
    expect(transactions).toBe(3)
    expect(res.statusCode).toBe(200)
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1'])
    expect(res.body.data.rejected.map((g) => g.errors)).toEqual([
      [{ row: 2, field: null, code: 'IMPORT_FAILED' }], [notProcessed(3)], [notProcessed(4)],
    ])
    expect(callsWith(store, 'UPDATE import_batches')).toHaveLength(1)
    expect(JSON.stringify(res.body)).not.toContain('secreto')
  })
})
