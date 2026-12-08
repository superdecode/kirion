import { describe, expect, it } from 'vitest'
import { queuedRecepcionBoxCounts } from './queuedRecepcion'

describe('queuedRecepcionBoxCounts', () => {
  it('counts queued scans per order and ignores other queue items', () => {
    const queue = [
      { type: 'recepcion_scan', payload: { orderId: 'o1', codigo_escaneado: 'A' } },
      { type: 'recepcion_scan', payload: { orderId: 'o1', codigo_escaneado: 'B' } },
      { type: 'recepcion_scan', payload: { orderId: 7, codigo_escaneado: 'C' } },
      { type: 'recepcion_relocate_ubicacion', payload: { orderId: 'o1' } },
      { type: 'despacho_order_scan', payload: { orderId: 'o1' } },
      { type: 'recepcion_scan', payload: {} },
    ]
    expect(queuedRecepcionBoxCounts(queue)).toEqual({ o1: 2, 7: 1 })
  })

  it('returns an empty object for an empty or missing queue', () => {
    expect(queuedRecepcionBoxCounts([])).toEqual({})
    expect(queuedRecepcionBoxCounts(undefined)).toEqual({})
  })
})
