import { describe, it, expect } from 'vitest'
import { ordersError, normalizeOrdersBlock } from '../modules/wms/utils/surtidoImportOrders.js'
import { makeOrder } from './helpers/surtidoImportFakes.js'

describe('ordersError', () => {
  it('accepts a well formed block, including an empty one', () => {
    expect(ordersError([makeOrder('A')])).toBeNull()
    expect(ordersError([])).toBeNull()
  })

  it.each([
    ['missing', undefined],
    ['not an array', {}],
    ['row not an object', ['x']],
    ['missing order number', [makeOrder('')]],
    ['order number over the cap', [makeOrder('x'.repeat(256))]],
    ['NUL in text', [makeOrder('A', { receiver_name: 'a\u0000b' })]],
    ['text field over the cap', [makeOrder('A', { receiver_name: 'x'.repeat(501) })]],
    ['repeated order', [makeOrder('A'), makeOrder('A')]],
    ['bad total', [makeOrder('A', { total_expected: -1 })]],
    ['boxes not an array', [makeOrder('A', { expected_boxes: 'x' })]],
    ['box not an object', [makeOrder('A', { expected_boxes: ['x'] })]],
    ['codes not strings', [makeOrder('A', { expected_boxes: [{ canonical: 'A', codes: [1], quantity: 1 }] })]],
    ['code too long', [makeOrder('A', { expected_boxes: [{ canonical: 'A', codes: ['x'.repeat(101)], quantity: 1 }] })]],
    ['too many boxes', [makeOrder('A', { expected_boxes: Array.from({ length: 5001 }, () => ({ canonical: 'A', codes: ['A'], quantity: 1 })) })]],
    ['bad quantity', [makeOrder('A', { expected_boxes: [{ canonical: 'A', codes: ['A'], quantity: 0 }] })]],
  ])('rejects %s with INVALID_ORDERS', (_name, orders) => {
    expect(ordersError(orders)).toBe('INVALID_ORDERS')
  })
})

describe('normalizeOrdersBlock', () => {
  it('maps by order number with normalized boxes and the sheet total', () => {
    const map = normalizeOrdersBlock([makeOrder('A', { total_expected: 7 })])
    expect(map.get('A')).toMatchObject({
      orderNo: 'A', thirdOrderNo: 'T-A', receiverName: 'Destino SA', logisticsTrackNo: 'TR-1',
      logisticsChannel: 'Canal', outboundDeliveryAt: '2026-12-01 09:00', totalExpected: 7,
    })
    expect(map.get('A').expectedBoxes[1]).toEqual({ canonical: '111111112', codes: ['111111112'], quantity: 2 })
  })

  it('falls back to the sum of quantities when the total is missing', () => {
    expect(normalizeOrdersBlock([makeOrder('A', { total_expected: null })]).get('A').totalExpected).toBe(4)
  })
})

it('rejects a snapshot whose quantities exceed the total cap even if the declared total is small', () => {
  const boxes = [
    { canonical: 'AAAA1', codes: ['AAAA1'], quantity: 1000000 },
    { canonical: 'BBBB1', codes: ['BBBB1'], quantity: 1 },
  ]
  expect(ordersError([makeOrder('A', { expected_boxes: boxes, total_expected: 1 })])).toBe('INVALID_ORDERS')
})
