import { describe, it, expect, vi } from 'vitest'
import {
  isOfflineFolioId,
  buildOfflineFolio,
  remapFolioQueueItems,
  resolveFolioItem,
  applyFolioRemap,
  applyFolioRemaps,
  pendingFolioScansFromQueue,
  pendingOrderScansFromQueue,
  queuedOrderBoxCounts,
  queuedDestinoBoxCounts,
  guardServerAction,
} from './offlineFolio'

describe('isOfflineFolioId', () => {
  it('only accepts offline-f- strings', () => {
    expect(isOfflineFolioId('offline-f-1')).toBe(true)
    expect(isOfflineFolioId('offline-1')).toBe(false)
    expect(isOfflineFolioId('9a1b')).toBe(false)
    expect(isOfflineFolioId(5)).toBe(false)
    expect(isOfflineFolioId(null)).toBe(false)
  })
})

describe('buildOfflineFolio', () => {
  const body = {
    tipo: 'por_destino',
    conductor_id: 'c1',
    unidad_id: 'u1',
    fecha_salida: '2026-11-25',
    destino: 'MTY',
    validar_etiquetado: false,
    orders: [{ outbound_order_no: 'OBC1', bultos: 0, bultos_esperados: 3 }],
  }

  it('returns the getFolio shape with temp ids and catalog names', () => {
    const out = buildOfflineFolio(body, {
      now: 100,
      conductores: [{ id: 'c1', nombre: 'Luis' }],
      unidades: [{ id: 'u1', placa: 'ABC' }],
    })
    expect(out.folio).toMatchObject({
      id: 'offline-f-100',
      tipo: 'por_destino',
      folio_numero: 'OFF-100',
      estado: 'borrador',
      destino: 'MTY',
      validar_etiquetado: false,
      conductor_nombre: 'Luis',
      unidad_placa: 'ABC',
      total_ordenes: 1,
    })
    expect(out.folio.orders).toBeUndefined()
    expect(out.orders).toEqual([
      expect.objectContaining({ id: 'offline-o-100-0', folio_id: 'offline-f-100', outbound_order_no: 'OBC1', scans: [] }),
    ])
    expect(body.orders[0].id).toBeUndefined()
  })

  it('defaults to no orders and validar_etiquetado true', () => {
    const out = buildOfflineFolio({ tipo: 'por_orden' }, { now: 7 })
    expect(out.orders).toEqual([])
    expect(out.folio.validar_etiquetado).toBe(true)
    expect(out.folio.conductor_nombre).toBeNull()
  })
})

describe('remapFolioQueueItems', () => {
  it('rewrites only despacho scans that carry the temp id, immutably', () => {
    const other = { id: 3, type: 'surtido_event', payload: { folioId: 'offline-f-1' } }
    const real = { id: 4, type: 'despacho_folio_scan', payload: { folioId: 'r9', body: {} } }
    const queue = [
      { id: 1, type: 'despacho_order_scan', payload: { folioId: 'offline-f-1', orderId: 'o1' } },
      { id: 2, type: 'despacho_folio_scan', payload: { folioId: 'offline-f-1', body: { codigo_caja: 'A' } } },
      other,
      real,
    ]
    const out = remapFolioQueueItems(queue, 'offline-f-1', 'R1')
    expect(out[0].payload.folioId).toBe('R1')
    expect(out[1].payload).toEqual({ folioId: 'R1', body: { codigo_caja: 'A' } })
    expect(out[2]).toBe(other)
    expect(out[3]).toBe(real)
    expect(queue[0].payload.folioId).toBe('offline-f-1')
  })
})

describe('resolveFolioItem', () => {
  it('maps through the remap table and leaves unknown ids alone', () => {
    const item = { id: 1, type: 'despacho_folio_scan', payload: { folioId: 'offline-f-1', body: {} } }
    expect(resolveFolioItem(item, { 'offline-f-1': { folioId: 'R1' } }).payload.folioId).toBe('R1')
    expect(resolveFolioItem(item, {})).toBe(item)
  })
})

describe('applyFolioRemap / applyFolioRemaps', () => {
  const tabs = [
    { id: 'a', folioId: 'offline-f-1', tipo: 'por_destino', label: 'OFF-1' },
    { id: 'b', folioId: 'R2', tipo: 'por_orden', label: 'F-2' },
  ]

  it('replaces folioId and label of the temp tab only', () => {
    const out = applyFolioRemap(tabs, { tempFolioId: 'offline-f-1', folioId: 'R1', folio_numero: 'F-1' })
    expect(out[0]).toEqual({ id: 'a', folioId: 'R1', tipo: 'por_destino', label: 'F-1' })
    expect(out[1]).toBe(tabs[1])
    expect(tabs[0].folioId).toBe('offline-f-1')
  })

  it('returns the same array when nothing matches', () => {
    expect(applyFolioRemap(tabs, { tempFolioId: 'offline-f-9', folioId: 'X' })).toBe(tabs)
  })

  it('applies all persisted remaps', () => {
    const out = applyFolioRemaps(tabs, { 'offline-f-1': { folioId: 'R1', folio_numero: 'F-1' } })
    expect(out[0].folioId).toBe('R1')
  })
})

describe('pending scans from queue', () => {
  const queue = [
    { id: 1, type: 'despacho_folio_scan', payload: { folioId: 'F', body: { codigo_caja: 'A', matched_order_no: 'O1' } } },
    { id: 2, type: 'despacho_folio_scan', payload: { folioId: 'F', body: { codigo_caja: 'SKU', es_sku: true } } },
    { id: 3, type: 'despacho_folio_scan', payload: { folioId: 'G', body: { codigo_caja: 'B' } } },
    { id: 4, type: 'despacho_order_scan', payload: { folioId: 'F', orderId: 'o1', codigo_caja: 'C' } },
    { id: 5, type: 'despacho_order_scan', payload: { folioId: 'F', orderId: 'o2', codigo_caja: 'D' } },
  ]

  it('lists por_destino box scans of the folio', () => {
    expect(pendingFolioScansFromQueue(queue, 'F')).toEqual([{ code: 'A', matchedOrderNo: 'O1' }])
  })

  it('lists por_orden scans of one order', () => {
    expect(pendingOrderScansFromQueue(queue, 'F', 'o1')).toEqual(['C'])
  })
})

describe('guardServerAction', () => {
  it('blocks the action for a temp folio and runs it for a real one', () => {
    const fn = vi.fn(() => 'ran')
    const onBlocked = vi.fn()
    expect(guardServerAction('offline-f-1', fn, onBlocked)('x')).toBeUndefined()
    expect(fn).not.toHaveBeenCalled()
    expect(onBlocked).toHaveBeenCalledTimes(1)
    expect(guardServerAction('R1', fn, onBlocked)('x', 2)).toBe('ran')
    expect(fn).toHaveBeenCalledWith('x', 2)
  })
})

import { isRejectedFolio as _isRejectedFolio, rejectedFolioInfo as _rejectedFolioInfo } from './offlineFolio'

describe('isRejectedFolio', () => {
  it('reads rejectedFolios and names the existing folio', () => {
    const store = { rejectedFolios: { 'offline-f-1': 'dup' }, rejectedFolioNumeros: { 'offline-f-1': 'F-9' } }
    expect(_isRejectedFolio(store, 'offline-f-1')).toBe(true)
    expect(_isRejectedFolio(store, 'offline-f-2')).toBe(false)
    expect(_isRejectedFolio({}, null)).toBe(false)
    expect(_rejectedFolioInfo(store, 'offline-f-1')).toEqual({ reason: 'dup', existingFolioNumero: 'F-9' })
    expect(_rejectedFolioInfo(store, 'x')).toBeNull()
  })
})

describe('queued box counts', () => {
  const queue = [
    { type: 'despacho_order_scan', payload: { folioId: 'f1', orderId: 'o1', codigo_caja: 'A' } },
    { type: 'despacho_order_scan', payload: { folioId: 'f1', orderId: 'o1', codigo_caja: 'B', es_sku: true } },
    { type: 'despacho_order_scan', payload: { folioId: 'f1', orderId: 'o2', codigo_caja: 'C' } },
    { type: 'despacho_order_scan', payload: { folioId: 'other', orderId: 'o1', codigo_caja: 'D' } },
    { type: 'despacho_folio_scan', payload: { folioId: 'f1', body: { codigo_caja: 'E', matched_order_no: 'OBC1' } } },
    { type: 'despacho_folio_scan', payload: { folioId: 'f1', body: { codigo_caja: 'F', matched_order_no: 'OBC1' } } },
    { type: 'despacho_folio_scan', payload: { folioId: 'f1', body: { codigo_caja: 'G', es_sku: true, matched_order_no: 'OBC1' } } },
    { type: 'despacho_folio_scan', payload: { folioId: 'f1', body: { codigo_caja: 'H' } } },
  ]

  it('counts por_orden boxes per order, skipping SKU records and other folios', () => {
    expect(queuedOrderBoxCounts(queue, 'f1')).toEqual({ o1: 1, o2: 1 })
  })

  it('counts por_destino boxes per order number, skipping SKU records and unmatched codes', () => {
    expect(queuedDestinoBoxCounts(queue, 'f1')).toEqual({ OBC1: 2 })
  })

  it('returns empty counts for an empty queue', () => {
    expect(queuedOrderBoxCounts(undefined, 'f1')).toEqual({})
    expect(queuedDestinoBoxCounts([], 'f1')).toEqual({})
  })
})
