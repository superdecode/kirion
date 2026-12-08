import { describe, expect, it, vi } from 'vitest'
import router from '../modules/wms/routes/wms.routes.js'
import { commitBatch } from '../modules/wms/services/pickBatchService.js'
import { tenantLockKey } from '../shared/utils/tenantLock.js'
import { makeRes } from './helpers/surtidoImportFakes.js'

const sessionId = '01234567-89ab-4cde-8f01-23456789abcd'
const session = {
  id: sessionId, status: 'open', operator_id: 1, outbound_order_no: 'OBC1',
  expected_boxes: [{ canonical: 'AAA1', codes: ['AAA1'], quantity: 1 }],
}
const event = {
  ...session, id: 'event1', session_id: sessionId, scanned_code: 'AAA1',
  normalized_code: 'AAA1', scan_result: 'ok',
}
const handler = (path, method) => router.stack.find(
  ({ route }) => route?.path === path && route.methods[method],
).route.stack.at(-1).handle

describe('Surtido box capture', () => {
  it.each([
    ['/scan-event', 'post', { session_id: sessionId, scanned_code: 'AAA1', scan_result: 'ok' }, 201, 6, 'INSERT INTO pick_events'],
    ['/scan-event/manual', 'post', { session_id: sessionId, scanned_code: 'AAA1', manual_reason_id: 1 }, 201, 6, 'INSERT INTO pick_events'],
    ['/scan-event/:id', 'put', { quantity: 1 }, 200, 4, 'UPDATE pick_events'],
  ])('%s preserves duplicate handling and does not take an advisory lock', async (path, method, body, status, resultIndex, write) => {
    const query = vi.fn(async (sql) => {
      if (sql.includes('SELECT id, operator_id') || sql.includes('SELECT * FROM pick_sessions')) return { rows: [session] }
      if (sql.includes('SELECT e.*,') && sql.includes('JOIN pick_sessions')) return { rows: [event] }
      if (sql.includes('FROM pick_manual_reasons')) return { rows: [{ id: 1, nombre: 'Motivo' }] }
      if (sql.includes('existing_count')) return { rows: [{ existing_count: 1 }] }
      if (sql.includes(write)) return { rows: [{ ...event, scan_result: 'duplicate' }] }
      return { rows: [] }
    })
    const tTransaction = vi.fn((cb) => cb({ query }))
    const req = { body, params: { id: event.id }, tenantId: 't1', user: { id: 1 }, fullUser: { id: 1 }, tQuery: query, tTransaction }
    const res = makeRes()
    await handler(path, method)(req, res)

    expect(query.mock.calls.some(([sql]) => sql.includes('pg_advisory_xact_lock'))).toBe(false)
    // /scan-event runs in one transaction that row-locks the session (no advisory lock);
    // the manual and edit endpoints keep their single-statement queries.
    expect(tTransaction).toHaveBeenCalledTimes(path === '/scan-event' ? 1 : 0)
    if (path === '/scan-event') {
      expect(query.mock.calls.some(([sql]) => sql.includes('FROM pick_sessions WHERE id = $1') && sql.includes('FOR UPDATE'))).toBe(true)
    }
    expect(query.mock.calls.find(([sql]) => sql.includes(write))[1][resultIndex]).toBe('duplicate')
    expect(res.statusCode).toBe(status)
    expect(res.body).toMatchObject({ success: true, data: { scan_result: 'duplicate' } })
  })
})

const lockQuery = ['SELECT pg_advisory_xact_lock($1::bigint)', [tenantLockKey('t1', 'surtido-import')]]

it('locks only on session creation before reading or inserting the session', async () => {
  const complete = { ...session, status: 'complete', total_expected: 1, total_scanned: 1 }
  const query = vi.fn(async (sql) => ({ rows: sql.includes('FROM pick_sessions') ? [complete] : [] }))
  const res = makeRes()
  await handler('/scan-session', 'post')({
    tenantId: 't1', user: { id: 1 }, body: { outbound_order_no: 'OBC1' },
    tTransaction: (cb) => cb({ query }),
  }, res)
  expect(query.mock.calls[0]).toEqual(lockQuery)
  expect(res.body).toMatchObject({ success: true, reused: true, data: { id: sessionId } })
})

it('locks on batch confirmation before checking already validated orders', async () => {
  const query = vi.fn(async (sql) => ({ rows: sql.includes('SELECT DISTINCT ON') ? [
    { ...session, status: 'complete', total_expected: 1, total_scanned: 1 },
  ] : [] }))
  await expect(commitBatch({ tenantId: 't1', tTransaction: (cb) => cb({ query }) }, {
    orders: [{ outbound_order_no: 'OBC1' }],
  })).rejects.toMatchObject({ code: 'ORDERS_ALREADY_VALIDATED', orders: expect.any(Array) })
  expect(query.mock.calls[0]).toEqual(lockQuery)
})
