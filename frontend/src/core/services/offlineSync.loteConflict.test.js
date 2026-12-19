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

import { commitPickBatch } from '../../modules/Surtido/services/surtidoService'
import { useOfflineStore } from '../stores/offlineStore'
import { setCurrentOwnerGetter } from '../offline/currentOwner'
import { syncModuleQueue } from './offlineSync'

const conflict = (orders) => Object.assign(new Error('409'), {
  response: { status: 409, data: { code: 'ORDERS_ALREADY_VALIDATED', details: { orders: orders.map((o) => ({ outbound_order_no: o })) } } },
})
const payload = { fecha_lote: 'd', tarimas: [], orders: [{ outbound_order_no: 'A' }, { outbound_order_no: 'B' }] }

describe('lote_commit rejected for already validated orders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setCurrentOwnerGetter(() => ({ tenantId: 'acme', userId: 1 }))
    useOfflineStore.setState({ queue: [], moduleQueue: [], lastSyncError: null, syncing: false })
  })

  it('saves the remaining orders and archives only the conflicting detail instead of dropping the whole batch', async () => {
    commitPickBatch.mockRejectedValueOnce(conflict(['A'])).mockResolvedValueOnce({ success: true })
    useOfflineStore.getState().enqueueModule({ type: 'lote_commit', payload })
    const res = await syncModuleQueue()
    expect(commitPickBatch).toHaveBeenCalledTimes(2)
    expect(commitPickBatch.mock.calls[1][0].orders.map((o) => o.outbound_order_no)).toEqual(['B'])
    expect(res.synced).toBe(1)
    expect(useOfflineStore.getState().moduleQueue).toHaveLength(0)
  })

  it('archives the whole batch when every order was already validated', async () => {
    commitPickBatch.mockRejectedValueOnce(conflict(['A', 'B']))
    useOfflineStore.getState().enqueueModule({ type: 'lote_commit', payload })
    const res = await syncModuleQueue()
    expect(commitPickBatch).toHaveBeenCalledTimes(1)
    expect(res.synced).toBe(0)
    expect(useOfflineStore.getState().moduleQueue).toHaveLength(0)
  })
})
