import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, String(value)) },
    removeItem: (key) => { storage.delete(key) },
  })
})

vi.mock('./api', () => ({ default: { post: vi.fn() } }))
vi.mock('../offline/kvStore', () => ({
  kvDel: vi.fn().mockResolvedValue(undefined),
  kvGet: vi.fn().mockResolvedValue(undefined),
  kvSet: vi.fn().mockResolvedValue(true),
}))

import api from './api'
import { useDeadLetterStore } from '../stores/deadLetterStore'
import { useOfflineStore } from '../stores/offlineStore'
import { getSyncedScanGuiaId, syncModuleQueue, syncOfflineQueue } from './offlineSync'

const recepcionScan = {
  id: 1,
  type: 'recepcion_scan',
  payload: { orderId: 87, codigo_escaneado: 'CAJA-100', ubicacion: 'T-17' },
}

const dropscan = { id: 2, kind: 'scan', sessionId: 12, tarimaId: 4, codigo_guia: 'GUIA-200', peso_kg: 2.75 }

const duplicate = (data) => Object.assign(new Error('409'), {
  response: { status: 409, data: { error: 'DUPLICADO', ...data } },
})

const letters = () => useDeadLetterStore.getState().letters

beforeEach(() => {
  api.post.mockReset()
  useOfflineStore.setState({ queue: [], moduleQueue: [], syncing: false, lastSyncError: null })
  useDeadLetterStore.setState({ letters: [], lost: 0 })
})

describe('shared offline replay confirmations', () => {
  it.each([
    ['duplicado', 'codigo_ya_validado', /duplicad/i],
    ['no_encontrado', 'codigo_no_pertenece_orden', /no (se encontr|pertenece)/i],
  ])('archives a Recepción scan rejected as %s by a 200 response', async (resultado, motivo, reason) => {
    useOfflineStore.setState({ moduleQueue: [recepcionScan] })
    api.post.mockResolvedValue({ status: 200, data: { resultado, motivo, codigo: 'CAJA-100', event: { resultado, ubicacion: 'T-17' } } })

    const result = await syncModuleQueue()

    expect(api.post).toHaveBeenCalledWith('/recepcion/orders/87/scan', { codigo_escaneado: 'CAJA-100', ubicacion: 'T-17' })
    expect(result).toMatchObject({ synced: 0, failed: 1 })
    expect(result.errors[0]).toMatch(reason)
    expect(useOfflineStore.getState().moduleQueue).toEqual([])
    expect(letters()).toMatchObject([{
      id: 1,
      type: 'recepcion_scan',
      payload: { orderId: 87, codigo_escaneado: 'CAJA-100', ubicacion: 'T-17' },
      reason: expect.stringMatching(reason),
    }])
  })

  it('syncs a confirmed Recepción scan', async () => {
    useOfflineStore.setState({ moduleQueue: [recepcionScan] })
    api.post.mockResolvedValue({ status: 200, data: { resultado: 'correcto', event: { id: 120 } } })

    expect(await syncModuleQueue()).toEqual({ synced: 1, failed: 0, errors: [] })
    expect(useOfflineStore.getState().moduleQueue).toEqual([])
    expect(letters()).toEqual([])
  })

  it('keeps a Recepción scan pending when there is no event ID to confirm it', async () => {
    useOfflineStore.setState({ moduleQueue: [recepcionScan] })
    api.post.mockResolvedValue({ status: 200, data: { resultado: 'correcto' } })

    const result = await syncModuleQueue()

    expect(result).toMatchObject({ synced: 0, failed: 1 })
    expect(useOfflineStore.getState().moduleQueue).toEqual([recepcionScan])
    expect(letters()).toEqual([])
    expect(result.errors[0]).toMatch(/confirm/i)
  })

  it('archives a DropScan duplicate from another pallet with its captured weight', async () => {
    useOfflineStore.setState({ queue: [dropscan] })
    api.post.mockRejectedValue(duplicate({ duplicado_en: 'otra_tarima', tarima_original: 'T-28' }))

    const result = await syncOfflineQueue()

    expect(result).toMatchObject({ synced: 0, failed: 1 })
    expect(useOfflineStore.getState().queue).toEqual([])
    expect(letters()).toMatchObject([{
      id: 2,
      type: 'dropscan_scan',
      payload: { codigo_guia: 'GUIA-200', tarimaId: 4, peso_kg: 2.75 },
      reason: expect.stringContaining('T-28'),
    }])
  })

  it('archives the weight entered while a DropScan replay is in flight', async () => {
    const scan = { ...dropscan, peso_kg: null }
    useOfflineStore.setState({ queue: [scan] })
    api.post.mockImplementation(async () => {
      useOfflineStore.getState().setQueuedScanPeso(scan.id, 3.25)
      throw duplicate({ duplicado_en: 'otra_tarima', tarima_original: 'T-28' })
    })

    await syncOfflineQueue()

    expect(letters()).toMatchObject([{ payload: { peso_kg: 3.25 } }])
  })

  it('still confirms a DropScan duplicate on the same pallet with its guide ID', async () => {
    const scan = { ...dropscan, id: 3 }
    useOfflineStore.setState({ queue: [scan] })
    api.post.mockRejectedValue(duplicate({ duplicado_en: 'tarima_actual', guia_id: 94 }))

    expect(await syncOfflineQueue()).toEqual({ synced: 1, failed: 0, skipped: 0, errors: [] })
    expect(useOfflineStore.getState().queue).toEqual([])
    expect(getSyncedScanGuiaId(scan.id)).toBe(94)
    expect(letters()).toEqual([])
  })

  it('keeps an unknown event queued and surfaces the compatibility error', async () => {
    const item = { id: 4, type: 'future_event', payload: { code: 'ABC' } }
    useOfflineStore.setState({ moduleQueue: [item] })

    const result = await syncModuleQueue()

    expect(result).toMatchObject({ synced: 0, failed: 1 })
    expect(useOfflineStore.getState().moduleQueue).toEqual([item])
    expect(letters()).toEqual([])
    expect(api.post).not.toHaveBeenCalled()
    expect(result.errors[0]).toMatch(/incompatible.*future_event|future_event.*incompatible/i)
    expect(useOfflineStore.getState().lastSyncError).toContain(result.errors[0])
  })
})
