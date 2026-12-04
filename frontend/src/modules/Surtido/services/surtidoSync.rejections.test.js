import 'fake-indexeddb/auto'
import React, { useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const data = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: (key) => { data.delete(key) },
  })
  vi.stubGlobal('navigator', { onLine: true })
})

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal(),
  useEffect: vi.fn(),
}))

vi.mock('./surtidoService', () => ({
  createScanSession: vi.fn(),
  updateScanSession: vi.fn(),
  addScanEvent: vi.fn(),
  addManualScanEvent: vi.fn(),
}))

vi.mock('../../../core/services/offlineSync', () => ({
  syncOfflineQueue: async () => ({ synced: 0, failed: 0 }),
  syncModuleQueue: async () => ({ synced: 0, failed: 0 }),
}))
vi.mock('../../../core/hooks/usePendingItems', () => ({
  usePendingItems: () => ({ total: 0 }),
}))
vi.mock('../../../core/components/common/PendingItemsModal', () => ({
  default: () => null,
}))

import ConnectionBanner from '../../../core/components/common/ConnectionBanner'
import * as kv from '../../../core/offline/kvStore'
import { kvGet } from '../../../core/offline/kvStore'
import { setCurrentOwnerGetter } from '../../../core/offline/currentOwner'
import { useDeadLetterStore } from '../../../core/stores/deadLetterStore'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { useSurtidoStore } from '../stores/surtidoStore'
import { addManualScanEvent, addScanEvent, createScanSession, updateScanSession } from './surtidoService'
import { syncSurtidoPendingQueue } from './surtidoSync'

const owner = { tenantId: 'acme', userId: 1 }
const tempId = 'offline-1'
const order = 'OBC-001'
const create = {
  key: 'create', kind: 'create_session', tempSessionId: tempId,
  payload: { body: { outbound_order_no: order, force: false } },
}
const scan = (key, id = tempId) => ({ key, payload: { session_id: id, scanned_code: key } })
const finalize = { key: 'close', kind: 'finalize', payload: { id: tempId, body: { status: 'complete' } } }
const location = { key: 'location', kind: 'ubicacion', payload: { id: tempId, body: { ubicacion_nota: 'A-1' } } }
const manual = { ...scan('manual'), kind: 'manual' }
const queue = (...items) => useSurtidoStore.setState({ pendingSync: items })
const letters = () => useDeadLetterStore.getState().letters
const responseError = (status, error) => Object.assign(new Error(`HTTP ${status}`), {
  response: { status, data: error ? { error } : {} },
})

beforeEach(async () => {
  vi.resetAllMocks()
  setCurrentOwnerGetter(() => owner)
  useOfflineStore.setState({ status: 'online' })
  useToastStore.setState({ toasts: [] })
  queue()
  await useDeadLetterStore.getState().clear()
})

afterEach(() => {
  setCurrentOwnerGetter(null)
  vi.restoreAllMocks()
})

afterAll(() => vi.unstubAllGlobals())

describe('Surtido permanent replay rejections', () => {
  it('keeps a rejected scan pending and reports when its archive write fails', async () => {
    const item = scan('BOX-1', 'real')
    addScanEvent.mockRejectedValue(responseError(422, 'Caja rechazada'))
    vi.spyOn(kv, 'kvSet').mockResolvedValueOnce(false)
    queue(item)

    expect(await syncSurtidoPendingQueue()).toMatchObject({ synced: 0, rejected: 0, pending: 1 })
    expect(useSurtidoStore.getState().pendingSync.map(({ key }) => key)).toEqual([item.key])
    expect(useOfflineStore.getState().lastSyncError).toMatch(/guardar.*pendiente/i)
    expect(await syncSurtidoPendingQueue()).toEqual({ synced: 0, rejected: 1, pending: 0 })
  })

  it('keeps the session rejection context when a dependent archive must be retried', async () => {
    createScanSession.mockRejectedValue(responseError(409, 'Orden rechazada'))
    const write = kv.kvSet
    vi.spyOn(kv, 'kvSet').mockImplementationOnce(write).mockResolvedValueOnce(false)
    queue(create, scan('BOX-1'), finalize)

    expect(await syncSurtidoPendingQueue()).toMatchObject({ rejected: 0, pending: 3 })
    expect(useOfflineStore.getState().lastSyncError).toMatch(/guardar.*pendiente/i)
    expect(await syncSurtidoPendingQueue()).toEqual({ synced: 0, rejected: 3, pending: 0 })
    expect(letters().map(({ id }) => id)).toEqual(['create', 'BOX-1', 'close'])
    expect(letters().every(({ reason }) => reason.includes(order))).toBe(true)
  })

  it.each([
    [409, 'Esta orden ya está siendo validada'],
    [400, 'Datos de la orden inválidos'],
  ])('records a rejected session (%s) and all its dependent captures', async (status, reason) => {
    const conflict = responseError(status, reason)
    if (status === 409) conflict.response.data.details = { status: 'open', operator: 'Otro operador' }
    createScanSession.mockRejectedValueOnce(conflict)
    queue(create, finalize, scan('BOX-1'), manual, location, scan('BOX-2', 'real-other'))

    expect(await syncSurtidoPendingQueue()).toEqual({ synced: 1, rejected: 5, pending: 0 })
    expect(addScanEvent.mock.calls).toEqual([[scan('BOX-2', 'real-other').payload]])
    expect(addManualScanEvent).not.toHaveBeenCalled()
    expect(updateScanSession).not.toHaveBeenCalled()

    expect(letters()).toEqual([
      expect.objectContaining({ id: 'create', type: 'surtido_create_session', payload: create.payload }),
      expect.objectContaining({ id: 'BOX-1', type: 'surtido_scan', payload: scan('BOX-1').payload }),
      expect.objectContaining({ id: 'manual', type: 'surtido_manual', payload: manual.payload }),
      expect.objectContaining({ id: 'location', type: 'surtido_ubicacion', payload: location.payload }),
      expect.objectContaining({ id: 'close', type: 'surtido_finalize', payload: finalize.payload }),
    ])
    for (const letter of letters()) {
      expect(letter.reason).toContain(order)
      expect(letter.reason).toContain(String(status))
      if (status === 400) expect(letter.reason).toContain(reason)
      else expect(letter.reason).toMatch(/otro operador/i)
    }
    expect((await kvGet('deadletters')).letters).toEqual(letters())
  })

  it.each([409, 422, 400])('records scan and manual event rejections (%s)', async (status) => {
    const scanned = scan('BOX-1', 'real')
    const entered = { ...scan('MAN-1', 'real'), kind: 'manual' }
    addScanEvent.mockRejectedValueOnce(responseError(status, 'Caja rechazada'))
    addManualScanEvent.mockRejectedValueOnce(responseError(status, 'Entrada rechazada'))
    queue(scanned, entered)

    expect(await syncSurtidoPendingQueue()).toEqual({ synced: 0, rejected: 2, pending: 0 })
    expect(letters()).toEqual([
      expect.objectContaining({ id: scanned.key, type: 'surtido_scan', payload: scanned.payload, reason: expect.stringContaining('Caja rechazada') }),
      expect.objectContaining({ id: entered.key, type: 'surtido_manual', payload: entered.payload, reason: expect.stringContaining('Entrada rechazada') }),
    ])
  })

  it('records a legacy orphan with a reason without submitting its temp ID', async () => {
    queue(scan('BOX-1'))
    expect(await syncSurtidoPendingQueue()).toEqual({ synced: 0, rejected: 1, pending: 0 })
    expect(addScanEvent).not.toHaveBeenCalled()
    expect(letters()).toMatchObject([
      { id: 'BOX-1', type: 'surtido_scan', reason: expect.stringMatching(/no se creó/i) },
    ])
  })

  it('keeps the failed order with its close even when an unrelated replay blocks FIFO', async () => {
    createScanSession.mockRejectedValueOnce(responseError(409, 'Esta orden ya está siendo validada'))
    addScanEvent.mockRejectedValueOnce(responseError(503))
    const unrelated = scan('BOX-2', 'real-other')
    queue(create, unrelated, scan('BOX-1'), finalize)

    expect(await syncSurtidoPendingQueue()).toEqual({ synced: 0, rejected: 3, pending: 1 })
    expect(useSurtidoStore.getState().pendingSync.map(({ key }) => key)).toEqual([unrelated.key])
    expect(letters().map(({ id }) => id)).toEqual(['create', 'BOX-1', 'close'])
    expect(letters().every(({ reason }) => reason.includes(order))).toBe(true)
  })

  it('preserves FIFO and replays the close last using the remapped session', async () => {
    const calls = []
    const first = scan('BOX-1')
    const remap = vi.fn()
    createScanSession.mockImplementation(async () => { calls.push('create'); return { data: { id: 'real' } } })
    addScanEvent.mockImplementation(async (payload) => { calls.push(payload.scanned_code) })
    addManualScanEvent.mockImplementation(async () => { calls.push('manual') })
    updateScanSession.mockImplementation(async (_id, body) => { calls.push(body.status || 'location') })
    queue(create, finalize, first, location, manual)

    expect(await syncSurtidoPendingQueue(remap)).toEqual({ synced: 5, rejected: 0, pending: 0 })
    expect(calls).toEqual(['create', 'BOX-1', 'location', 'manual', 'complete'])
    expect(remap).toHaveBeenCalledWith(tempId, 'real')
    expect(updateScanSession.mock.calls).toEqual([['real', location.payload.body], ['real', finalize.payload.body]])
    expect(addScanEvent).toHaveBeenCalledWith({ ...first.payload, session_id: 'real' })
    expect(first.payload.session_id).toBe(tempId)
    expect(letters()).toEqual([])
  })

  it.each([401, 403, 408, 429, 503])('keeps FIFO blocked on retryable status %s', async (status) => {
    const first = scan('BOX-1', 'real')
    const second = scan('BOX-2', 'real')
    addScanEvent.mockRejectedValueOnce(responseError(status))
    queue(first, second)

    expect(await syncSurtidoPendingQueue()).toEqual({ synced: 0, rejected: 0, pending: 2 })
    expect(addScanEvent.mock.calls).toEqual([[first.payload]])
    expect(letters()).toEqual([])
  })
})

it('shows the Surtido rejection count from the connection banner', async () => {
  addScanEvent.mockRejectedValue(responseError(409, 'Sesión cerrada'))
  queue(scan('BOX-1', 'real'), scan('BOX-2', 'real'))

  vi.stubGlobal('React', React)
  vi.stubGlobal('window', new EventTarget())
  renderToStaticMarkup(React.createElement(ConnectionBanner))
  const cleanups = useEffect.mock.calls.map(([effect]) => effect())
  try {
    await vi.waitFor(() => {
      const message = useI18nStore.getState().t('connection.surtidoRejected').replace('{count}', '2')
      expect(useToastStore.getState().toasts).toEqual([
        expect.objectContaining({ type: 'error', message }),
      ])
    })
  } finally {
    for (const cleanup of cleanups) cleanup?.()
  }
})
