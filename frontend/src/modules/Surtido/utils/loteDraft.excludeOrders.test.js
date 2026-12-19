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
