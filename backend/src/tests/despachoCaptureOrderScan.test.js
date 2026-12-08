import { describe, expect, it, vi } from 'vitest'
import router from '../modules/despacho/routes/folios.routes.js'
import { tenantLockKey } from '../shared/utils/tenantLock.js'
import { makeRes } from './helpers/despachoImportFakes.js'

const route = router.stack.find(({ route }) => route?.path === '/:id/orders/:orderId/scans' && route.methods.post)
const handler = route.route.stack.at(-1).handle

async function scan({ order = true } = {}) {
  const query = vi.fn(async (sql) => {
    if (sql.includes('FROM dispatch_folio_orders o') && sql.includes('JOIN dispatch_folios')) {
      return { rows: order ? [{ estado: 'en_proceso' }] : [] }
    }
    return { rows: [] }
  })
  const tTransaction = vi.fn((cb) => cb({ query }))
  const req = {
    tenantId: 't1', params: { id: 'f1', orderId: 'o1' }, user: { id: 7 },
    fullUser: { zona_horaria: 'America/Mexico_City' }, body: { codigo_caja: '12345678/1' },
    tQuery: query, tTransaction,
  }
  const res = makeRes()
  await handler(req, res)
  return { query, res, tTransaction }
}

describe('order-based live capture', () => {
  it('inserts and returns detail without taking an advisory lock', async () => {
    const { query, res, tTransaction } = await scan()
    expect(query.mock.calls.some(([sql]) => sql.includes('pg_advisory_xact_lock'))).toBe(false)
    // One transaction for the write (check + insert + progress), one for the detail read.
    expect(tTransaction).toHaveBeenCalledTimes(2)
    expect(query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO dispatch_order_scans'))).toHaveLength(1)
    expect(res.statusCode).toBe(200)
  })

  it('rejects an order id that does not belong to the given tenant and folio', async () => {
    const { query, res } = await scan({ order: false })
    const [sql, params] = query.mock.calls.find(([query]) => query.includes('FROM dispatch_folio_orders o'))
    expect(sql).toContain('f.tenant_id = o.tenant_id')
    expect(sql).toContain('o.tenant_id = $1 AND f.id = $2 AND o.id = $3')
    expect(params).toEqual(['t1', 'f1', 'o1'])
    expect(res.statusCode).toBe(409)
    expect(query.mock.calls.some(([query]) => query.includes('INSERT INTO dispatch_order_scans'))).toBe(false)
  })
})

it('captures a destination box without taking an advisory lock', async () => {
  const capture = router.stack.find(({ route }) => route?.path === '/:id/scans' && route.methods.post).route.stack.at(-1).handle
  const query = vi.fn(async (sql) => ({
    rows: sql.includes('SELECT estado FROM dispatch_folios') ? [{ estado: 'en_proceso' }]
      : sql.includes('SELECT id FROM dispatch_folio_orders') ? [{ id: 'o1' }]
        : sql.includes('INSERT INTO dispatch_order_scans') || sql.includes('SELECT s.*,') ? [{ id: 'scan1' }]
          : [],
  }))
  const req = {
    tenantId: 't1', params: { id: 'f1' }, user: { id: 7 },
    body: { codigo_caja: '12345678/1' },
    tQuery: query, tTransaction: (cb) => cb({ query }),
  }
  const res = makeRes()
  await capture(req, res)
  expect(query.mock.calls.some(([sql]) => sql.includes('pg_advisory_xact_lock'))).toBe(false)
  expect(res.statusCode).toBe(200)
  expect(res.body).toEqual({ scan: { id: 'scan1' } })
})

it.each([
  ['/:id/orders', { outbound_order_no: 'OBC1' }],
  ['/:id/orders/bulk', { orders: [{ outbound_order_no: 'OBC1' }] }],
])('locks before checking for concurrent assignments in %s', async (path, body) => {
  const attach = router.stack.find(({ route }) => route?.path === path && route.methods.post).route.stack.at(-1).handle
  const query = vi.fn(async (sql) => ({
    rows: sql.includes('SELECT estado') ? [{ estado: 'en_proceso' }]
      : sql.includes('DISTINCT ON') ? [{ outbound_order_no: 'OBC1', reason: 'folio', folio_numero: 'DSP-1' }]
        : [],
  }))
  const req = {
    tenantId: 't1', params: { id: 'f1' }, user: { id: 7 }, body,
    tQuery: query, tTransaction: (cb) => cb({ query }),
  }
  const res = makeRes()
  await attach(req, res)
  expect(query.mock.calls[0]).toEqual(['SELECT pg_advisory_xact_lock($1::bigint)', [tenantLockKey('t1', 'despacho-folio')]])
  expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO dispatch_folio_orders'))).toBe(false)
})
