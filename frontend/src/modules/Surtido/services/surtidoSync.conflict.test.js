import 'fake-indexeddb/auto'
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

vi.mock('./surtidoService', () => ({
  createScanSession: vi.fn(), updateScanSession: vi.fn(), addScanEvent: vi.fn(), addManualScanEvent: vi.fn(),
  upsertOrderTracking: vi.fn(),
}))

import { setCurrentOwnerGetter } from '../../../core/offline/currentOwner'
import { useDeadLetterStore } from '../../../core/stores/deadLetterStore'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { useSurtidoStore } from '../stores/surtidoStore'
import { addScanEvent, createScanSession, updateScanSession } from './surtidoService'
import { syncSurtidoPendingQueue, retrySessionConflict, discardSessionConflict, listSessionConflicts } from './surtidoSync'

const owner = { tenantId: 'acme', userId: 1 }
const tempId = 'offline-1'
const order = 'OBC-001'
const create = { key: 'create', kind: 'create_session', tempSessionId: tempId, payload: { body: { outbound_order_no: order, force: false } } }
const scan = (key, id = tempId) => ({ key, payload: { session_id: id, scanned_code: key } })
const finalize = { key: 'close', kind: 'finalize', payload: { id: tempId, body: { status: 'complete' } } }
const queue = (...items) => useSurtidoStore.setState({ pendingSync: items })
const keys = () => useSurtidoStore.getState().pendingSync.map((i) => i.key)
const letters = () => useDeadLetterStore.getState().letters
const openConflict = () => Object.assign(new Error('HTTP 409'), {
  response: { status: 409, data: { error: 'Esta orden ya está siendo validada', details: { status: 'open', operator: 'Evelyn', session_id: 'srv-1' } } },
})

beforeEach(async () => {
  vi.resetAllMocks()
  setCurrentOwnerGetter(() => owner)
  useOfflineStore.setState({ status: 'online' })
  useSurtidoStore.setState({ sessionRemaps: {} })
  queue()
  await useDeadLetterStore.getState().clear()
})
afterEach(() => { setCurrentOwnerGetter(null); vi.restoreAllMocks() })
afterAll(() => vi.unstubAllGlobals())

describe('session opened by another operator when replaying an offline session', () => {
  it('keeps the scans pending, flags the conflict and does not archive anything', async () => {
    createScanSession.mockRejectedValueOnce(openConflict())
    queue(create, scan('BOX-1'), scan('BOX-2'), finalize, scan('BOX-3', 'real-other'))

    const res = await syncSurtidoPendingQueue()
    expect(res).toMatchObject({ synced: 1, rejected: 0, conflicts: 1 })
    expect(addScanEvent.mock.calls).toEqual([[scan('BOX-3', 'real-other').payload]])
    expect(keys()).toEqual(['create', 'BOX-1', 'BOX-2', 'close'])
    expect(letters()).toEqual([])
    expect(listSessionConflicts()).toEqual([
      expect.objectContaining({ key: 'create', order, operator: 'Evelyn', pendingCount: 3 }),
    ])
  })

  it('does not call the server again for a blocked session on later syncs', async () => {
    createScanSession.mockRejectedValueOnce(openConflict())
    queue(create, scan('BOX-1'))
    await syncSurtidoPendingQueue()
    createScanSession.mockClear()
    await syncSurtidoPendingQueue()
    expect(createScanSession).not.toHaveBeenCalled()
    expect(keys()).toEqual(['create', 'BOX-1'])
  })

  it('retry closes the other session (force) and replays the scans on the remapped session', async () => {
    createScanSession.mockRejectedValueOnce(openConflict())
    queue(create, scan('BOX-1'), finalize)
    await syncSurtidoPendingQueue()

    createScanSession.mockResolvedValueOnce({ data: { id: 'real' } })
    addScanEvent.mockResolvedValue({})
    updateScanSession.mockResolvedValue({})
    const res = await retrySessionConflict('create')
    expect(createScanSession).toHaveBeenLastCalledWith({ outbound_order_no: order, force: true })
    expect(addScanEvent).toHaveBeenCalledWith({ ...scan('BOX-1').payload, session_id: 'real' })
    expect(res).toMatchObject({ synced: 3, pending: 0 })
    expect(listSessionConflicts()).toEqual([])
    expect(letters()).toEqual([])
  })

  it('discard archives the session and its scans as rejected, with the order in the reason', async () => {
    createScanSession.mockRejectedValueOnce(openConflict())
    queue(create, scan('BOX-1'), finalize)
    await syncSurtidoPendingQueue()

    expect(await discardSessionConflict('create')).toBe(3)
    expect(keys()).toEqual([])
    expect(letters().map(({ id }) => id)).toEqual(['create', 'BOX-1', 'close'])
    expect(letters().every(({ reason }) => reason.includes(order))).toBe(true)
  })

  it('a conflict on a forced session is still a permanent rejection', async () => {
    createScanSession.mockRejectedValueOnce(openConflict())
    queue({ ...create, payload: { body: { outbound_order_no: order, force: true } } }, scan('BOX-1'))
    expect(await syncSurtidoPendingQueue()).toMatchObject({ rejected: 2 })
    expect(listSessionConflicts()).toEqual([])
  })
})
