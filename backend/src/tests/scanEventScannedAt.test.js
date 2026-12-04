import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import router from '../modules/wms/routes/wms.routes.js'
import { makeRes } from './helpers/surtidoImportFakes.js'

const serverTime = '2026-03-01T06:00:00.000Z'
const sessionId = '01234567-89ab-4cde-8f01-23456789abcd'
const session = {
  id: sessionId, operator_id: 1, status: 'open',
  expected_boxes: [{ canonical: 'BOX1', codes: ['BOX1'], quantity: 1 }],
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(serverTime))
})

afterEach(() => vi.useRealTimers())

const cases = [
  ['original time', '2026-02-28T10:20:30.123Z', '2026-02-28T10:20:30.123Z'],
  ['time with offset', '2026-02-28T23:30:00-06:00', '2026-03-01T05:30:00.000Z'],
  ['exactly seven days old', '2026-02-22T06:00:00.000Z', '2026-02-22T06:00:00.000Z'],
  ['exactly five minutes ahead', '2026-03-01T06:05:00.000Z', '2026-03-01T06:05:00.000Z'],
  ['more than seven days old', '2026-02-22T05:59:59.999Z', serverTime],
  ['beyond clock tolerance', '2026-03-01T06:05:00.001Z', serverTime],
  ['impossible calendar date', '2026-02-29T05:30:00Z', serverTime],
  ['impossible clock time', '2026-02-28T24:00:00Z', serverTime],
  ['non-ISO date', 'Feb 28 2026 10:20:30 UTC', serverTime],
  ['missing time zone', '2026-02-28T10:20:30', serverTime],
  ['non-string value', 1772344800000, serverTime],
  ['null value', null, serverTime],
  ['legacy payload', undefined, serverTime],
]

describe.each([
  ['/scan-event', { scan_result: 'ok' }],
  ['/scan-event', { scan_result: 'duplicate' }],
  ['/scan-event', { scan_result: 'not_found' }],
  ['/scan-event/manual', { manual_reason_id: 1 }],
])('POST %s %j', (path, fields) => {
  it.each(cases)('persists the expected instant for %s', async (_label, scannedAt, expected) => {
    const tQuery = vi.fn(async (sql, params) => {
      if (sql.startsWith('SELECT') && sql.includes('FROM pick_sessions')) return { rows: [session] }
      if (sql.includes('FROM pick_manual_reasons')) return { rows: [{ id: 1, nombre: 'Motivo' }] }
      if (sql.includes('existing_count')) return { rows: [{ existing_count: 0 }] }
      if (sql.includes('INSERT INTO pick_events')) {
        // Model the column default and resolve the parameter bound to scanned_at.
        const [, columns, values] = sql.match(/pick_events\s*\(([^)]+)\)\s*VALUES\s*\((.+)\)\s*RETURNING/s)
        if (!columns.split(',').some(column => column.trim() === 'scanned_at')) {
          return { rows: [{ scanned_at: serverTime }] }
        }
        expect(columns.trim()).toMatch(/,\s*scanned_at$/)
        const binding = values.match(/COALESCE\(\$(\d+)::timestamptz, now\(\)\)\s*$/i)
        expect(binding).not.toBeNull()
        const timestamp = params[Number(binding[1]) - 1]
        return { rows: [{ scanned_at: new Date(timestamp === null ? serverTime : timestamp).toISOString() }] }
      }
      return { rows: [] }
    })
    const req = {
      body: { session_id: sessionId, scanned_code: 'BOX1', ...fields },
      tenantId: 'tenant1', user: { id: 1 }, fullUser: { id: 1 }, tQuery,
    }
    if (scannedAt !== undefined) req.body.scanned_at = scannedAt
    const handler = router.stack.find(({ route }) => route?.path === path && route.methods.post)
      .route.stack.at(-1).handle
    const res = makeRes()

    await handler(req, res)

    expect(res.statusCode).toBe(201)
    expect(res.body).toMatchObject({ success: true, data: { scanned_at: expected } })
  })
})
