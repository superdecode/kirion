import { describe, it, expect } from 'vitest'
import { excludeOrdersFromPayload } from './loteDraft'

describe('excludeOrdersFromPayload', () => {
  const payload = { fecha_lote: '2026-12-18', notes: null, tarimas: [{ tarima_ref: 'T1' }], orders: [{ outbound_order_no: 'A' }, { outbound_order_no: 'B' }, { outbound_order_no: 'C' }] }
  it('drops only the excluded orders and keeps the rest of the payload', () => {
    const out = excludeOrdersFromPayload(payload, ['B'])
    expect(out.orders.map((o) => o.outbound_order_no)).toEqual(['A', 'C'])
    expect(out.tarimas).toEqual(payload.tarimas)
    expect(payload.orders).toHaveLength(3)
  })
  it('returns every order when nothing is excluded', () => {
    expect(excludeOrdersFromPayload(payload, []).orders).toHaveLength(3)
    expect(excludeOrdersFromPayload(payload, undefined).orders).toHaveLength(3)
  })
})

import { keepOnlyOrders, boxesByOrder } from './loteDraft'

describe('depuradora draft helpers', () => {
  const draft = {
    dateKey: 'd', tarimas: [{ ref: 'T01' }], activeTarimaRef: 'T01',
    scans: [
      { id: '1', orderNo: 'A', result: 'ok' }, { id: '2', orderNo: 'A', result: 'ok' },
      { id: '3', orderNo: 'B', result: 'ok' }, { id: '4', orderNo: 'B', result: 'duplicate' },
      { id: '5', orderNo: null, result: 'not_found' },
    ],
  }
  it('keeps only the scans of the orders left in the draft', () => {
    const out = keepOnlyOrders(draft, ['B'])
    expect(out.scans.map((s) => s.id)).toEqual(['3', '4'])
    expect(out.tarimas).toEqual(draft.tarimas)
    expect(draft.scans).toHaveLength(5)
    expect(keepOnlyOrders(draft, []).scans).toEqual([])
  })
  it('counts only valid boxes per order', () => {
    expect([...boxesByOrder(draft)]).toEqual([['A', 2], ['B', 1]])
  })
})
