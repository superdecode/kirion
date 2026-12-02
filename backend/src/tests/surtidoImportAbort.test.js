import { vi, describe, it, expect } from 'vitest'
import { makeAbortingClient } from './helpers/abortingClient.js'
import { BOXES, makeOrder, makeRow } from './helpers/surtidoImportFakes.js'

vi.mock('../config/database.js', () => ({
  query: vi.fn(() => { throw new Error('sin base en pruebas') }),
  isDatabaseUnavailableError: () => false,
}))

const { writeSurtidoOrder } = await import('../modules/wms/utils/surtidoImportWrite.js')
const { buildSurtidoImportPlan } = await import('../modules/wms/utils/surtidoImportPlan.js')
const { normalizeOrdersBlock } = await import('../modules/wms/utils/surtidoImportOrders.js')

const ctx = {
  tz: 'America/Mexico_City', now: new Date('2026-12-02T20:00:00Z'),
  operators: new Map([['ana@x.com', { id: 5, name: 'Ana Lopez', email: 'ana@x.com' }]]),
  orders: normalizeOrdersBlock([makeOrder('ORD1', { expected_boxes: BOXES })]),
  sessions: new Map(), tracking: new Map(), planUsage: { limit: null, used: 0 },
}
const [group] = buildSurtidoImportPlan([makeRow(1)], ctx).groups

// Una sesion abierta creada por la captura entre la lectura y el INSERT: 23505 aborta la transaccion.
function raceHandler() {
  let raced = false
  return (text, _params, state) => {
    if (text.includes('INSERT INTO pick_sessions') && !raced) {
      raced = true
      state.aborted = true
      throw Object.assign(new Error('duplicate key pick_sessions_open_per_order'), { code: '23505' })
    }
    if (text.includes('FROM usuarios')) return { rows: [{ id: 5 }] }
    if (text.includes('LIMIT 1 FOR UPDATE')) {
      return { rows: raced ? [{ id: 'racer', status: 'open', notes: null, total_expected: 4, expected_boxes: [] }] : [] }
    }
    if (text.includes('MAX(scanned_at)')) {
      return { rows: [{ status: 'open', total_expected: 4, total_scanned: 1, completed_at: null, last_scan_at: new Date() }] }
    }
    if (text.includes('SELECT * FROM pick_order_tracking LIMIT 0')) return { rows: [], fields: [{ name: 'updated_at' }] }
    return null
  }
}

describe('session insert collision (23505)', () => {
  it('recovers through a savepoint instead of running on an aborted transaction', async () => {
    const { client, state } = makeAbortingClient({ handlers: [raceHandler()] })
    const result = await writeSurtidoOrder(client, {
      tenantId: 't1', batchId: 'b1', reference: null, record: group.record, importer: { id: 99 },
    })
    expect(result.session).toMatchObject({ id: 'racer', created: false })
    expect(state.log.some((q) => q.startsWith('SAVEPOINT surtido_session'))).toBe(true)
    expect(state.log.some((q) => q.startsWith('ROLLBACK TO SAVEPOINT surtido_session'))).toBe(true)
    expect(state.log.filter((q) => q.includes('INSERT INTO pick_events'))).toHaveLength(1)
    expect(state.aborted).toBe(false)
  })
})
