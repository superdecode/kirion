import { describe, it, expect } from 'vitest'
import { validateCommitPayload, resolveEventResults, findLockedOrders } from '../modules/wms/services/pickBatchService.js'
import { normalizeExpectedBoxes } from '../modules/wms/utils/pickBoxes.js'

const payloadValido = {
  fecha_lote: '2026-08-17',
  tarimas: [{ tarima_ref: 'T01', ubicacion_nota: 'A1-01-01-01', closed_at: '2026-08-17T18:00:00.000Z' }],
  orders: [{
    outbound_order_no: 'OBC-1',
    total_expected: 1,
    expected_boxes: [{ canonical: 'AAA1', codes: ['AAA1'], quantity: 1 }],
    events: [{
      client_event_id: 'e1', scanned_code: 'AAA-1', normalized_code: 'AAA-1',
      matched_box_type: 'AAA1', scan_result: 'ok', quantity: 1,
      tarima_ref: 'T01', ubicacion_nota: 'A1-01-01-01',
      forced_date_mismatch: false, scanned_at: '2026-08-17T17:59:00.000Z',
    }],
  }],
}

describe('validateCommitPayload', () => {
  it('acepta un payload completo', () => {
    expect(validateCommitPayload(payloadValido)).toEqual({ ok: true })
  })

  it('exige la fecha del lote', () => {
    expect(validateCommitPayload({ ...payloadValido, fecha_lote: '' }).ok).toBe(false)
  })

  it('exige formato ISO en la fecha', () => {
    expect(validateCommitPayload({ ...payloadValido, fecha_lote: '17/08/2026' }).ok).toBe(false)
  })

  it('rechaza un cuerpo que no es objeto', () => {
    expect(validateCommitPayload(null).ok).toBe(false)
  })

  it('rechaza un lote sin ordenes', () => {
    expect(validateCommitPayload({ ...payloadValido, orders: [] }).ok).toBe(false)
  })

  it('rechaza un lote sin tarimas', () => {
    expect(validateCommitPayload({ ...payloadValido, tarimas: [] }).ok).toBe(false)
  })

  it('rechaza una orden sin OBC', () => {
    const body = { ...payloadValido, orders: [{ ...payloadValido.orders[0], outbound_order_no: '' }] }
    expect(validateCommitPayload(body).ok).toBe(false)
  })

  it('rechaza una orden sin eventos', () => {
    const body = { ...payloadValido, orders: [{ ...payloadValido.orders[0], events: [] }] }
    expect(validateCommitPayload(body).ok).toBe(false)
  })

  it('rechaza un evento sin client_event_id', () => {
    const events = [{ ...payloadValido.orders[0].events[0], client_event_id: '' }]
    const body = { ...payloadValido, orders: [{ ...payloadValido.orders[0], events }] }
    expect(validateCommitPayload(body).ok).toBe(false)
  })

  it('rechaza un evento sin scanned_code', () => {
    const events = [{ ...payloadValido.orders[0].events[0], scanned_code: '  ' }]
    const body = { ...payloadValido, orders: [{ ...payloadValido.orders[0], events }] }
    expect(validateCommitPayload(body).ok).toBe(false)
  })

  it('rechaza un resultado de escaneo no permitido', () => {
    const events = [{ ...payloadValido.orders[0].events[0], scan_result: 'not_found' }]
    const body = { ...payloadValido, orders: [{ ...payloadValido.orders[0], events }] }
    expect(validateCommitPayload(body).ok).toBe(false)
  })

  it('rechaza una tarima sin ubicacion', () => {
    const body = { ...payloadValido, tarimas: [{ tarima_ref: 'T01', ubicacion_nota: '' }] }
    expect(validateCommitPayload(body).ok).toBe(false)
  })

  it('rechaza un evento que apunta a una tarima ajena al lote', () => {
    const events = [{ ...payloadValido.orders[0].events[0], tarima_ref: 'T09' }]
    const body = { ...payloadValido, orders: [{ ...payloadValido.orders[0], events }] }
    expect(validateCommitPayload(body).ok).toBe(false)
  })

  it('rechaza client_event_id repetidos dentro del mismo lote', () => {
    const e = payloadValido.orders[0].events[0]
    const body = { ...payloadValido, orders: [{ ...payloadValido.orders[0], events: [e, { ...e }] }] }
    expect(validateCommitPayload(body).ok).toBe(false)
  })
})

describe('resolveEventResults', () => {
  const boxes = normalizeExpectedBoxes([
    { canonical: 'AAA1', codes: ['AAA1'], quantity: 1 },
    { canonical: 'AAA2', codes: ['AAA2'], quantity: 2 },
  ])
  const ev = (over) => ({
    client_event_id: 'x', scanned_code: 'AAA-1', normalized_code: 'AAA-1',
    scan_result: 'ok', quantity: 1, tarima_ref: 'T01', ubicacion_nota: 'A1-01-01-01',
    forced_date_mismatch: false, scanned_at: '2026-08-17T17:59:00.000Z', ...over,
  })

  it('confirma un ok que esta en el snapshot', () => {
    const { events } = resolveEventResults(boxes, [ev({})])
    expect(events[0].resolved_result).toBe('ok')
    expect(events[0].resolved_box_type).toBe('AAA1')
  })

  it('degrada a duplicate al exceder la cantidad esperada', () => {
    const { events } = resolveEventResults(boxes, [ev({ client_event_id: 'a' }), ev({ client_event_id: 'b' })])
    expect(events.map(e => e.resolved_result)).toEqual(['ok', 'duplicate'])
  })

  it('respeta una cantidad esperada mayor a uno', () => {
    const dos = [
      ev({ client_event_id: 'a', normalized_code: 'AAA-2' }),
      ev({ client_event_id: 'b', normalized_code: 'AAA-2' }),
    ]
    expect(resolveEventResults(boxes, dos).events.map(e => e.resolved_result)).toEqual(['ok', 'ok'])
  })

  it('marca unexpected un codigo fuera del snapshot', () => {
    const { events } = resolveEventResults(boxes, [ev({ normalized_code: 'ZZZ-9' })])
    expect(events[0].resolved_result).toBe('unexpected')
  })

  it('marca unexpected un alias ambiguo', () => {
    const compartido = normalizeExpectedBoxes([
      { canonical: 'BBB1', codes: ['BBB1', 'CAJA'], quantity: 1 },
      { canonical: 'BBB2', codes: ['BBB2', 'CAJA'], quantity: 1 },
    ])
    const { events } = resolveEventResults(compartido, [ev({ normalized_code: 'CAJA' })])
    expect(events[0].resolved_result).toBe('unexpected')
  })

  it('deja pasar un duplicate declarado por el cliente', () => {
    const { events } = resolveEventResults(boxes, [ev({ scan_result: 'duplicate' })])
    expect(events[0].resolved_result).toBe('duplicate')
  })

  it('un duplicate del cliente no consume la unidad esperada', () => {
    const { events } = resolveEventResults(boxes, [
      ev({ client_event_id: 'a', scan_result: 'duplicate' }),
      ev({ client_event_id: 'b' }),
    ])
    expect(events[1].resolved_result).toBe('ok')
  })

  it('reporta error cuando la orden no trae snapshot', () => {
    const { errors, events } = resolveEventResults([], [ev({})])
    expect(errors.length).toBeGreaterThan(0)
    expect(events[0].resolved_result).toBe('unexpected')
  })

  it('no revienta con una lista vacia de eventos', () => {
    expect(resolveEventResults(boxes, []).events).toEqual([])
  })

  it('respeta cajas ya escaneadas en OTRA sesion (seedCounts)', () => {
    // Simula una orden que ya tenia 1 escaneo real de AAA1 (limite 1) en una
    // sesion previa (por ejemplo, validada por orden y despues reabierta para
    // terminarla por lote). Sin el seed, este evento se contaria como 'ok' de
    // nuevo — una caja fisica contada dos veces en total_scanned.
    const seed = new Map([['AAA1', 1]])
    const { events } = resolveEventResults(boxes, [ev({})], seed)
    expect(events[0].resolved_result).toBe('duplicate')
  })

  it('el seed se suma al conteo dentro del propio commit', () => {
    const seed = new Map([['AAA2', 1]])
    const dos = [
      ev({ client_event_id: 'a', normalized_code: 'AAA-2' }),
      ev({ client_event_id: 'b', normalized_code: 'AAA-2' }),
    ]
    // AAA2 permite 2; el seed ya consumió 1, así que solo queda 1 unidad libre.
    expect(resolveEventResults(boxes, dos, seed).events.map(e => e.resolved_result)).toEqual(['ok', 'duplicate'])
  })

  it('sin seed el comportamiento no cambia', () => {
    const { events } = resolveEventResults(boxes, [ev({})], new Map())
    expect(events[0].resolved_result).toBe('ok')
  })
})

describe('findLockedOrders', () => {
  const fila = (over) => ({
    outbound_order_no: 'OBC-1', status: 'complete',
    total_expected: 2, total_scanned: 2, operator_nombre: 'Ana', ...over,
  })

  it('bloquea una orden terminada', () => {
    expect(findLockedOrders([fila({})]).map(o => o.outbound_order_no)).toEqual(['OBC-1'])
  })

  it('no bloquea una orden abierta', () => {
    expect(findLockedOrders([fila({ status: 'open' })])).toEqual([])
  })

  it('no bloquea una sesion cerrada a medias', () => {
    expect(findLockedOrders([fila({ total_scanned: 1 })])).toEqual([])
  })

  it('no bloquea una sesion sin cajas esperadas', () => {
    expect(findLockedOrders([fila({ total_expected: 0, total_scanned: 0 })])).toEqual([])
  })

  it('bloquea cuando se escaneo de mas', () => {
    expect(findLockedOrders([fila({ total_scanned: 5 })])).toHaveLength(1)
  })

  it('devuelve vacio sin filas', () => {
    expect(findLockedOrders([])).toEqual([])
  })
})

import { classifyReplays } from '../modules/wms/services/pickBatchService.js'

describe('classifyReplays (idempotent commit retry)', () => {
  const order = (obc, ids) => ({ outbound_order_no: obc, events: ids.map((client_event_id) => ({ client_event_id })) })

  it('recognizes an order whose events were all already saved, with the batch they were saved in', () => {
    const result = classifyReplays([order('A', ['e1', 'e2'])], [
      { client_event_id: 'e1', outbound_order_no: 'A', batch_id: 'B1' },
      { client_event_id: 'e2', outbound_order_no: 'A', batch_id: 'B1' },
    ])
    expect(result.get('A')).toEqual({ replay: true, batchId: 'B1' })
  })

  it('is not a replay when any event is missing or belongs to another order', () => {
    const result = classifyReplays([order('A', ['e1', 'e2']), order('B', ['e3'])], [
      { client_event_id: 'e1', outbound_order_no: 'A', batch_id: 'B1' },
      { client_event_id: 'e3', outbound_order_no: 'OTHER', batch_id: 'B1' },
    ])
    expect(result.get('A').replay).toBe(false)
    expect(result.get('B').replay).toBe(false)
  })

  it('is a replay without batch when the events were saved outside a batch', () => {
    const result = classifyReplays([order('A', ['e1'])], [{ client_event_id: 'e1', outbound_order_no: 'A', batch_id: null }])
    expect(result.get('A')).toEqual({ replay: true, batchId: null })
  })

  it('an order without events is never a replay', () => {
    expect(classifyReplays([order('A', [])], []).get('A').replay).toBe(false)
  })
})

import { verifyBatch } from '../modules/wms/services/pickBatchService.js'

describe('verifyBatch (read-only check against the server)', () => {
  const ev = (id) => ({ client_event_id: id, scan_result: 'ok' })
  const orders = [
    { outbound_order_no: 'NEW', events: [ev('n1'), ev('n2')] },
    { outbound_order_no: 'SAVED', events: [ev('s1')] },
    { outbound_order_no: 'OTHER', events: [ev('o1')] },
  ]
  const tQuery = async (sql) => (sql.includes('FROM pick_events')
    ? { rows: [{ client_event_id: 's1', outbound_order_no: 'SAVED', batch_id: 'B1' }] }
    : { rows: [
      { outbound_order_no: 'SAVED', status: 'complete', total_expected: 1, total_scanned: 1 },
      { outbound_order_no: 'OTHER', status: 'complete', total_expected: 2, total_scanned: 2, operator_nombre: 'ANA' },
    ] })

  it('separates what would be saved, what an earlier sync already saved and what conflicts', async () => {
    const out = await verifyBatch({ tenantId: 't', tQuery }, { orders })
    expect(out.por_guardar).toEqual([{ outbound_order_no: 'NEW', boxes: 2 }])
    expect(out.ya_guardadas).toEqual(['SAVED'])
    expect(out.conflictos).toEqual([{ outbound_order_no: 'OTHER', operator: 'ANA', total_scanned: 2, total_expected: 2 }])
  })
})
