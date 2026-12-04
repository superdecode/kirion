import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// The persisted store needs a working localStorage in the node test environment.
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
vi.mock('../../modules/Despacho/services/despachoService', () => ({
  addOrderScan: vi.fn(),
  addFolioScan: vi.fn(),
  createFolioRemote: vi.fn(),
  folioSnapshotKey: (id) => `despacho:folio:${id}`,
}))
vi.mock('../../modules/Recepcion/services/recepcionService', () => ({ scanCode: vi.fn(), relocateScanEvents: vi.fn() }))

import { useOfflineStore } from '../stores/offlineStore'
import { addScanEvent } from '../../modules/Surtido/services/surtidoService'
import { addOrderScan, addFolioScan, createFolioRemote } from '../../modules/Despacho/services/despachoService'
import { syncModuleQueue } from './offlineSync'

const TEMP = 'offline-f-100'
const httpErr = (status, error = 'x') => Object.assign(new Error(error), { response: { status, data: { error } } })
const networkError = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })

const body = { tipo: 'por_destino', conductor_id: 'c1', unidad_id: 'u1', fecha_salida: '2026-11-25', orders: [] }
const createItem = { id: 1, type: 'despacho_create_folio', payload: { tempFolioId: TEMP, body } }
const folioScan = (id, code, folioId = TEMP) => ({
  id, type: 'despacho_folio_scan', payload: { folioId, body: { codigo_caja: code, matched_order_no: 'OBC1' } },
})
const orderScan = (id, code, folioId = TEMP) => ({
  id, type: 'despacho_order_scan', payload: { folioId, orderId: 'o1', codigo_caja: code, tarima_ref: null },
})

describe('syncModuleQueue with offline-created despacho folios', () => {
  let events

  beforeEach(() => {
    vi.clearAllMocks()
    events = []
    globalThis.window = { dispatchEvent: (e) => { events.push(e); return true } }
    globalThis.CustomEvent = class {
      constructor(type, init) { this.type = type; this.detail = init?.detail }
    }
    useOfflineStore.setState({ moduleQueue: [], folioRemaps: {}, syncing: false })
  })

  it('creates the folio once, remaps dependent scans and emits despacho:folio-remap', async () => {
    useOfflineStore.setState({
      moduleQueue: [createItem, folioScan(2, 'A'), orderScan(3, 'B'), { id: 4, type: 'surtido_event', payload: {} }],
    })
    const folio = { id: 'R1', folio_numero: 'D-0001', tipo: 'por_destino' }
    createFolioRemote.mockResolvedValue({ folio, orders_added: 0 })
    addFolioScan.mockResolvedValue({})
    addOrderScan.mockResolvedValue({})
    addScanEvent.mockResolvedValue({})

    const result = await syncModuleQueue()

    expect(createFolioRemote).toHaveBeenCalledTimes(1)
    expect(createFolioRemote).toHaveBeenCalledWith(body)
    expect(addFolioScan).toHaveBeenCalledWith('R1', { codigo_caja: 'A', matched_order_no: 'OBC1' })
    expect(addOrderScan).toHaveBeenCalledWith('R1', 'o1', { codigo_caja: 'B', tarima_ref: null })
    expect(result).toEqual({ synced: 4, failed: 0, errors: [] })
    expect(useOfflineStore.getState().moduleQueue).toEqual([])
    expect(useOfflineStore.getState().folioRemaps).toEqual({ [TEMP]: { folioId: 'R1', folio_numero: 'D-0001' } })
    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('despacho:folio-remap')
    expect(events[0].detail).toEqual({ tempFolioId: TEMP, folio })
  })

  it('keeps the remapped scans persisted when the sync stops after the create', async () => {
    const original = folioScan(2, 'A')
    useOfflineStore.setState({ moduleQueue: [createItem, original] })
    createFolioRemote.mockResolvedValue({ folio: { id: 'R1', folio_numero: 'D-1' } })
    addFolioScan.mockRejectedValue(httpErr(503))

    await syncModuleQueue()

    const queue = useOfflineStore.getState().moduleQueue
    expect(queue).toHaveLength(1)
    expect(queue[0].payload.folioId).toBe('R1')
    expect(original.payload.folioId).toBe(TEMP)
  })

  it('drops and names every dependent when the create is rejected with a 4xx', async () => {
    useOfflineStore.setState({
      moduleQueue: [createItem, folioScan(2, 'A'), orderScan(3, 'B'), { id: 4, type: 'surtido_event', payload: {} }],
    })
    createFolioRemote.mockRejectedValue(httpErr(409, 'Orden ya en folio activo'))
    addScanEvent.mockResolvedValue({})

    const result = await syncModuleQueue()

    expect(addFolioScan).not.toHaveBeenCalled()
    expect(addOrderScan).not.toHaveBeenCalled()
    expect(addScanEvent).toHaveBeenCalledTimes(1)
    expect(result.synced).toBe(1)
    expect(result.failed).toBe(3)
    expect(result.errors).toHaveLength(3)
    expect(result.errors[0]).toContain('despacho_create_folio')
    expect(result.errors[0]).toContain('Orden ya en folio activo')
    expect(result.errors[1]).toContain('A')
    expect(result.errors[1]).toContain('folio offline')
    expect(result.errors[2]).toContain('B')
    expect(useOfflineStore.getState().moduleQueue).toEqual([])
    expect(events.filter((e) => e.type === 'despacho:folio-remap')).toHaveLength(0)
  })

  it.each([
    ['network error', networkError()],
    ['5xx', httpErr(500)],
    ['401', httpErr(401)],
    ['429', httpErr(429)],
  ])('keeps everything queued when the create hits a %s', async (_label, err) => {
    const queue = [createItem, folioScan(2, 'A')]
    useOfflineStore.setState({ moduleQueue: queue })
    createFolioRemote.mockRejectedValue(err)

    await syncModuleQueue()

    expect(addFolioScan).not.toHaveBeenCalled()
    expect(useOfflineStore.getState().moduleQueue).toEqual(queue)
  })

  it('resolves a scan enqueued late with the temp id through the persisted map', async () => {
    useOfflineStore.setState({ moduleQueue: [createItem] })
    createFolioRemote.mockResolvedValue({ folio: { id: 'R1', folio_numero: 'D-1' } })
    await syncModuleQueue()

    const { id: _ignored, ...late } = folioScan(0, 'LATE')
    useOfflineStore.getState().enqueueModule(late)
    expect(useOfflineStore.getState().moduleQueue[0].payload.folioId).toBe('R1')

    addFolioScan.mockResolvedValue({})
    await syncModuleQueue()
    expect(addFolioScan).toHaveBeenCalledWith('R1', { codigo_caja: 'LATE', matched_order_no: 'OBC1' })
    expect(createFolioRemote).toHaveBeenCalledTimes(1)
  })

  it('resolves a temp-id scan already in the queue through the map at replay', async () => {
    useOfflineStore.setState({
      moduleQueue: [orderScan(5, 'C')],
      folioRemaps: { [TEMP]: { folioId: 'R1', folio_numero: 'D-1' } },
    })
    addOrderScan.mockResolvedValue({})

    const result = await syncModuleQueue()

    expect(addOrderScan).toHaveBeenCalledWith('R1', 'o1', { codigo_caja: 'C', tarima_ref: null })
    expect(result.synced).toBe(1)
  })

  it('never posts an orphan temp-id scan and reports it', async () => {
    useOfflineStore.setState({ moduleQueue: [folioScan(2, 'X')] })

    const result = await syncModuleQueue()

    expect(addFolioScan).not.toHaveBeenCalled()
    expect(result.failed).toBe(1)
    expect(result.errors[0]).toContain('X')
    expect(useOfflineStore.getState().moduleQueue).toEqual([])
  })
})
