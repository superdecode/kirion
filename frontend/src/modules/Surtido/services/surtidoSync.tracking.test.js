import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.hoisted(() => {
  const mem = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)) },
      removeItem: (k) => { mem.delete(k) },
    },
  })
})

vi.mock('./surtidoService', () => ({
  createScanSession: vi.fn(), updateScanSession: vi.fn(), addScanEvent: vi.fn(), addManualScanEvent: vi.fn(),
  upsertOrderTracking: vi.fn(),
}))

import { updateScanSession, upsertOrderTracking } from './surtidoService'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { useSurtidoStore } from '../stores/surtidoStore'
import { setCurrentOwnerGetter } from '../../../core/offline/currentOwner'
import { syncSurtidoPendingQueue, upsertOrderTrackingOrQueue } from './surtidoSync'

const networkError = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })

describe('order tracking updates survive being offline', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setCurrentOwnerGetter(() => ({ tenantId: 'acme', userId: 1 }))
    useOfflineStore.setState({ status: 'online' })
    useSurtidoStore.setState({ pendingSync: [] })
  })

  it('sends directly when online', async () => {
    upsertOrderTracking.mockResolvedValue({})
    await upsertOrderTrackingOrQueue('OBC1', { status: 'validating' })
    expect(upsertOrderTracking).toHaveBeenCalledWith('OBC1', { status: 'validating' })
    expect(useSurtidoStore.getState().pendingSync).toHaveLength(0)
  })

  it('queues without calling the network when offline', async () => {
    useOfflineStore.setState({ status: 'offline' })
    await upsertOrderTrackingOrQueue('OBC1', { status: 'validating' })
    expect(upsertOrderTracking).not.toHaveBeenCalled()
    const [item] = useSurtidoStore.getState().pendingSync
    expect(item).toMatchObject({ kind: 'tracking', payload: { obc: 'OBC1', body: { status: 'validating' } } })
  })

  it('queues when the request fails with a network error', async () => {
    upsertOrderTracking.mockRejectedValue(networkError())
    await upsertOrderTrackingOrQueue('OBC1', { status: 'complete' })
    expect(useSurtidoStore.getState().pendingSync).toHaveLength(1)
  })

  it('does not queue a permanent 4xx rejection', async () => {
    upsertOrderTracking.mockRejectedValue(Object.assign(new Error('bad'), { response: { status: 400 } }))
    await upsertOrderTrackingOrQueue('OBC1', { status: 'complete' })
    expect(useSurtidoStore.getState().pendingSync).toHaveLength(0)
  })

  it('keeps only the latest queued status per order', async () => {
    useOfflineStore.setState({ status: 'offline' })
    await upsertOrderTrackingOrQueue('OBC1', { status: 'validating' })
    await upsertOrderTrackingOrQueue('OBC2', { status: 'validating' })
    await upsertOrderTrackingOrQueue('OBC1', { status: 'complete' })
    const items = useSurtidoStore.getState().pendingSync
    expect(items).toHaveLength(2)
    expect(items.find((i) => i.payload.obc === 'OBC1').payload.body.status).toBe('complete')
  })

  it('replays tracking after the session close and clears it', async () => {
    const calls = []
    updateScanSession.mockImplementation(async () => { calls.push('finalize') })
    upsertOrderTracking.mockImplementation(async () => { calls.push('tracking') })
    useOfflineStore.setState({ status: 'offline' })
    await upsertOrderTrackingOrQueue('OBC1', { status: 'complete' })
    useSurtidoStore.getState().enqueueSync({ key: 'FINALIZE_9', kind: 'finalize', payload: { id: 9, body: { status: 'complete' } } })
    useOfflineStore.setState({ status: 'online' })
    const res = await syncSurtidoPendingQueue()
    expect(calls).toEqual(['finalize', 'tracking'])
    expect(res.synced).toBe(2)
    expect(useSurtidoStore.getState().pendingSync).toHaveLength(0)
  })
})
