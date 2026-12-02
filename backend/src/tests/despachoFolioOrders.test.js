import { describe, it, expect, vi } from 'vitest'
import {
  findOrderConflicts, ORDER_PROGRESS_BY_ID_SQL, FOLIO_ORDERS_PROGRESS_SQL, UNASSIGNED_ORDER_NO,
} from '../modules/despacho/utils/folioOrders.js'

const caseBlock = (sql) => sql.match(/CASE[\s\S]*?END/)[0].replace(/\s+/g, ' ')

describe('findOrderConflicts', () => {
  it('returns nothing without orders and does not query', async () => {
    const run = vi.fn()
    expect(await findOrderConflicts(run, 't1', [])).toEqual([])
    expect(run).not.toHaveBeenCalled()
  })

  it('queries by tenant, orders and the excluded folio', async () => {
    const run = vi.fn(async () => ({ rows: [{ outbound_order_no: 'A', reason: 'folio' }] }))
    expect(await findOrderConflicts(run, 't1', ['A'], 'f9')).toEqual([{ outbound_order_no: 'A', reason: 'folio' }])
    expect(run.mock.calls[0][1]).toEqual(['t1', ['A'], 'f9'])
    expect(run.mock.calls[0][0]).toContain("fo.estado = 'devolucion'")
  })
})

describe('progress statements', () => {
  it('the per-folio statement applies the same estado rule as the per-order capture statement', () => {
    expect(caseBlock(FOLIO_ORDERS_PROGRESS_SQL)).toBe(caseBlock(ORDER_PROGRESS_BY_ID_SQL))
  })

  it('both ignore sku rows and scope by tenant', () => {
    for (const sql of [ORDER_PROGRESS_BY_ID_SQL, FOLIO_ORDERS_PROGRESS_SQL]) {
      expect(sql).toContain('NOT s.es_sku')
      expect(sql).toContain('tenant_id')
    }
  })

  it('exports the SIN-ORDEN bucket name used by the capture', () => {
    expect(UNASSIGNED_ORDER_NO).toBe('SIN-ORDEN')
  })
})
