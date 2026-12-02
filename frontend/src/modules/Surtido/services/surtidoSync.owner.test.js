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
}))

import { addScanEvent } from './surtidoService'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { useSurtidoStore } from '../stores/surtidoStore'
import { useInventarioStore } from '../../Inventario/stores/inventarioStore'
import { setCurrentOwnerGetter } from '../../../core/offline/currentOwner'
import { syncSurtidoPendingQueue } from './surtidoSync'

const A = { tenantId: 'acme', userId: 1 }
const B = { tenantId: 'acme', userId: 2 }

describe('Surtido pending queue ownership', () => {
  let current
  beforeEach(() => {
    vi.clearAllMocks()
    current = A
    setCurrentOwnerGetter(() => current)
    useOfflineStore.setState({ status: 'online' })
    useSurtidoStore.setState({ pendingSync: [] })
  })

  it('stamps the owner in enqueueSync (Surtido and Inventario)', () => {
    useSurtidoStore.getState().enqueueSync({ key: 'k1', kind: 'scan', payload: { session_id: 1 } })
    expect(useSurtidoStore.getState().pendingSync[0].owner).toEqual(A)
    useInventarioStore.setState({ pendingSync: [] })
    useInventarioStore.getState().enqueueSync({ key: 'i1', payload: {} })
    expect(useInventarioStore.getState().pendingSync[0].owner).toEqual(A)
  })

  it('replays only the current user items and leaves the others queued', async () => {
    addScanEvent.mockResolvedValue({})
    useSurtidoStore.getState().enqueueSync({ key: 'a', kind: 'scan', payload: { session_id: 1 } })
    current = B
    useSurtidoStore.getState().enqueueSync({ key: 'b', kind: 'scan', payload: { session_id: 2 } })
    const res = await syncSurtidoPendingQueue()
    expect(res.synced).toBe(1)
    expect(addScanEvent).toHaveBeenCalledTimes(1)
    expect(useSurtidoStore.getState().pendingSync.map((i) => i.key)).toEqual(['a'])
  })

  it('adopts unstamped legacy items for the current user once', async () => {
    addScanEvent.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 500 } }))
    useSurtidoStore.setState({ pendingSync: [{ key: 'old', kind: 'scan', payload: { session_id: 5 } }] })
    await syncSurtidoPendingQueue()
    expect(useSurtidoStore.getState().pendingSync[0].owner).toEqual(A)
    current = B
    addScanEvent.mockClear()
    await syncSurtidoPendingQueue()
    expect(addScanEvent).not.toHaveBeenCalled()
  })
})
