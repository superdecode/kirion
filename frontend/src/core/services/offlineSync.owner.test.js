import 'fake-indexeddb/auto'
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

vi.mock('./api', () => ({ default: { post: vi.fn(), get: vi.fn() } }))
vi.mock('../../modules/DropScan/services/dropscanService', () => ({ startSession: vi.fn(), updateGuiaPeso: vi.fn() }))
vi.mock('../../modules/Surtido/services/surtidoService', () => ({ addScanEvent: vi.fn(), commitPickBatch: vi.fn() }))
vi.mock('../../modules/Inventario/services/inventarioService', () => ({ saveInventorySession: vi.fn() }))
vi.mock('../../modules/Despacho/services/despachoService', () => ({ addOrderScan: vi.fn(), addFolioScan: vi.fn(), createFolioRemote: vi.fn(), folioSnapshotKey: (id) => `despacho:folio:${id}` }))
vi.mock('../../modules/Recepcion/services/recepcionService', () => ({ scanCode: vi.fn(), relocateScanEvents: vi.fn() }))

import api from './api'
import { addScanEvent } from '../../modules/Surtido/services/surtidoService'
import { useOfflineStore } from '../stores/offlineStore'
import { useDeadLetterStore } from '../stores/deadLetterStore'
import { setCurrentOwnerGetter } from '../offline/currentOwner'
import { syncOfflineQueue, syncModuleQueue } from './offlineSync'

const A = { tenantId: 'acme', userId: 1 }
const B = { tenantId: 'acme', userId: 2 }

describe('per-item ownership', () => {
  let current
  beforeEach(() => {
    vi.clearAllMocks()
    current = A
    setCurrentOwnerGetter(() => current)
    useOfflineStore.setState({ queue: [], moduleQueue: [], lastSyncError: null, syncing: false })
  })

  it('stamps the owner on every queued item kind at enqueue time', () => {
    const s = useOfflineStore.getState()
    s.enqueue(1, 'G1', null)
    s.enqueueSessionCreate({ id: 9, kind: 'create_session', tempSessionId: 'offline-1' })
    s.enqueueModule({ type: 'surtido_event', payload: {} })
    const st = useOfflineStore.getState()
    expect(st.queue.map((i) => i.owner)).toEqual([A, A])
    expect(st.moduleQueue[0].owner).toEqual(A)
  })

  it('B scans join A queue but are stamped as B; B sync sends only B items and leaves A untouched', async () => {
    api.post.mockResolvedValue({})
    useOfflineStore.getState().enqueue(1, 'A-SCAN', null)
    current = B
    useOfflineStore.getState().enqueue(1, 'B-SCAN', null)
    const res = await syncOfflineQueue()
    expect(res.synced).toBe(1)
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post.mock.calls[0][1].codigo_guia).toBe('B-SCAN')
    const left = useOfflineStore.getState().queue
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ codigo_guia: 'A-SCAN', owner: A })
  })

  it('module queue: only the current user items are replayed', async () => {
    addScanEvent.mockResolvedValue({})
    useOfflineStore.getState().enqueueModule({ type: 'surtido_event', payload: { who: 'a' } })
    current = B
    useOfflineStore.getState().enqueueModule({ type: 'surtido_event', payload: { who: 'b' } })
    const res = await syncModuleQueue()
    expect(res.synced).toBe(1)
    expect(addScanEvent).toHaveBeenCalledWith({ who: 'b' })
    expect(useOfflineStore.getState().moduleQueue).toHaveLength(1)
    expect(useOfflineStore.getState().moduleQueue[0].owner).toEqual(A)
  })

  it('does nothing and keeps foreign items when only foreign items exist', async () => {
    useOfflineStore.getState().enqueue(1, 'G1', null)
    current = B
    const res = await syncOfflineQueue()
    expect(res.synced).toBe(0)
    expect(api.post).not.toHaveBeenCalled()
    expect(useOfflineStore.getState().queue).toHaveLength(1)
  })

  it('legacy items without a stamp sync once for the current user and are stamped when they stay', async () => {
    const err = Object.assign(new Error('boom'), { response: { status: 500 } })
    api.post.mockRejectedValueOnce(err)
    useOfflineStore.setState({ queue: [{ id: 5, kind: 'scan', sessionId: 3, codigo_guia: 'OLD', tarimaId: null }] })
    await syncOfflineQueue()
    expect(useOfflineStore.getState().queue[0].owner).toEqual(A)
    current = B
    api.post.mockClear()
    await syncOfflineQueue()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('legacy items are replayed as the current user', async () => {
    api.post.mockResolvedValue({})
    useOfflineStore.setState({ queue: [{ id: 5, kind: 'scan', sessionId: 3, codigo_guia: 'OLD', tarimaId: null }] })
    const res = await syncOfflineQueue()
    expect(res.synced).toBe(1)
  })

  it('migrates a persisted queueOwner onto unstamped items and drops the field', () => {
    const { migrate } = useOfflineStore.persist.getOptions()
    const out = migrate({
      queueOwner: B,
      queue: [{ id: 1, kind: 'scan' }, { id: 2, kind: 'scan', owner: A }],
      moduleQueue: [{ id: 3, type: 'x' }],
      deadLetters: [{ id: 9, type: 't', payload: {}, reason: 'r', at: 1 }],
    }, 0)
    expect(out.queueOwner).toBeUndefined()
    expect(out.queue[0].owner).toEqual(B)
    expect(out.queue[1].owner).toEqual(A)
    expect(out.moduleQueue[0].owner).toEqual(B)
    expect(out.legacyDeadLetters).toHaveLength(1)
    expect(out.deadLetters).toBeUndefined()
  })

  it('rehydrating an old persisted queue stamps its owner and moves dead letters to deadLetterStore', async () => {
    localStorage.setItem('wms-offline-queue', JSON.stringify({
      version: 0,
      state: {
        queueOwner: B,
        queue: [{ id: 1, kind: 'scan', sessionId: 2, codigo_guia: 'X' }],
        moduleQueue: [],
        deadLetters: [{ id: 'dl1', type: 'surtido_event', payload: {}, reason: 'r', at: 1 }],
      },
    }))
    useDeadLetterStore.setState({ letters: [], lost: 0, loaded: false })
    await useOfflineStore.persist.rehydrate()
    await new Promise((r) => setTimeout(r, 30))
    const s = useOfflineStore.getState()
    expect(s.queue[0].owner).toEqual(B)
    expect(s.queueOwner).toBeUndefined()
    expect(useDeadLetterStore.getState().letters.map((l) => l.id)).toEqual(['dl1'])
    expect(s.legacyDeadLetters).toEqual([])
  })
})
