import { vi, describe, it, expect, beforeEach } from 'vitest'
import { makeRow, makeStore, makeReq, makeRes } from './helpers/despachoImportFakes.js'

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

const { commitDespachoImport, createCommitHandler } = await import('../modules/despacho/routes/despachoImport.routes.js')
const { auditLog } = await import('../shared/middleware/auth.js')

beforeEach(() => {
  auditLog.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const notProcessed = (row) => ({ row, field: null, code: 'NOT_PROCESSED' })

// Cada folio confirmado avanza el reloj falso.
async function commitWithClock(rows, { msPerFolio, budgetMs }) {
  let time = 1000
  const store = makeStore()
  const req = makeReq(store, { rows, file_name: 'a.csv' })
  const run = req.tTransaction
  req.tTransaction = async (cb) => {
    const result = await run(cb)
    if (store.log.some((e) => e.sql.includes('pg_advisory_xact_lock'))) time += msPerFolio
    return result
  }
  const res = makeRes()
  await createCommitHandler({ clock: () => time, budgetMs })(req, res)
  return { res, store }
}

describe('commit stop conditions', () => {
  it('starts no more folios once the time budget is spent', async () => {
    const rows = [makeRow(1), makeRow(2), makeRow(3, { operador: 'no@x.com' }), makeRow(4)]
    const { res } = await commitWithClock(rows, { msPerFolio: 60, budgetMs: 100 })
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1', 'R2'])
    expect(res.body.data.rejected.map((g) => [g.reference, g.errors])).toEqual([
      ['R3', [{ row: 3, field: 'operador', code: 'UNKNOWN_OPERATOR' }]],
      ['R4', [notProcessed(4)]],
    ])
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ phase: 'finished', created_rows: 2, rejected_rows: 2 })
  })

  it('stops after the database becomes unavailable', async () => {
    const store = makeStore()
    const req = makeReq(store, { rows: [makeRow(1), makeRow(2), makeRow(3), makeRow(4)] })
    const run = req.tTransaction
    let transactions = 0
    req.tTransaction = async (cb) => {
      transactions += 1
      // 1 es el lote; la 3 es el segundo folio.
      if (transactions === 3) throw Object.assign(new Error('socket secreto'), { code: 'ECONNRESET' })
      return run(cb)
    }
    const res = makeRes()
    await commitDespachoImport(req, res)
    expect(transactions).toBe(3)
    expect(res.body.data.created.map((c) => c.reference)).toEqual(['R1'])
    expect(res.body.data.rejected.map((g) => g.errors)).toEqual([
      [{ row: 2, field: null, code: 'IMPORT_FAILED' }], [notProcessed(3)], [notProcessed(4)],
    ])
    expect(JSON.stringify(res.body)).not.toContain('secreto')
  })
})

it('does not write the first folio if waiting for the tenant lock exhausts the budget', async () => {
  let time = 0
  const store = makeStore({ onLock: () => { time = 90_000 } })
  const req = makeReq(store, { rows: [makeRow(1)] })
  const res = makeRes()
  await createCommitHandler({ clock: () => time })(req, res)
  expect(res.body.data.created).toEqual([])
  expect(res.body.data.rejected[0].errors).toEqual([notProcessed(1)])
})
