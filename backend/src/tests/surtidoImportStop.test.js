import { vi, describe, it, expect, beforeEach } from 'vitest'
import { makeRow, makeOrder, makeStore, makeReq, makeRes } from './helpers/surtidoImportFakes.js'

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

const { commitSurtidoImport, createCommitHandler } = await import('../modules/wms/routes/surtidoImport.routes.js')
const { auditLog } = await import('../shared/middleware/auth.js')

beforeEach(() => {
  auditLog.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const orders = ['ORD1', 'ORD2', 'ORD3', 'ORD4'].map((no) => makeOrder(no))
const rows = [1, 2, 3, 4].map((n) => makeRow(n, { orden_salida: `ORD${n}`, codigo_caja: '11111111/1' }))
const notProcessed = (row) => ({ row, field: null, code: 'NOT_PROCESSED' })

describe('commit stop conditions', () => {
  it('starts no more orders once the time budget is spent', async () => {
    let time = 1000
    const store = makeStore()
    const req = makeReq(store, { rows, orders })
    const run = req.tTransaction
    req.tTransaction = async (cb) => {
      const result = await run(cb)
      if (store.log.some((e) => e.sql.includes('pg_advisory_xact_lock'))) time += 60
      return result
    }
    const res = makeRes()
    await createCommitHandler({ clock: () => time, budgetMs: 100 })(req, res)
    expect(res.body.data.created.map((c) => c.outbound_order_no)).toEqual(['ORD1', 'ORD2'])
    expect(res.body.data.rejected.map((g) => g.errors)).toEqual([[notProcessed(3)], [notProcessed(4)]])
    expect(auditLog.mock.calls.at(-1)[4]).toMatchObject({ phase: 'finished', created_rows: 2, rejected_rows: 2 })
  })

  it('stops after the database becomes unavailable', async () => {
    const store = makeStore()
    const req = makeReq(store, { rows, orders })
    const run = req.tTransaction
    let transactions = 0
    req.tTransaction = async (cb) => {
      transactions += 1
      if (transactions === 3) throw Object.assign(new Error('socket secreto'), { code: 'ECONNRESET' })
      return run(cb)
    }
    const res = makeRes()
    await commitSurtidoImport(req, res)
    expect(res.body.data.created.map((c) => c.outbound_order_no)).toEqual(['ORD1'])
    expect(res.body.data.rejected.map((g) => g.errors)).toEqual([
      [{ row: 2, field: null, code: 'IMPORT_FAILED' }], [notProcessed(3)], [notProcessed(4)],
    ])
    expect(JSON.stringify(res.body)).not.toContain('secreto')
  })
})
