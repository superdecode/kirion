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
vi.mock('../../modules/DropScan/services/dropscanService', () => ({
  startSession: vi.fn(),
  updateGuiaPeso: vi.fn(),
}))
vi.mock('../../modules/Surtido/services/surtidoService', () => ({ addScanEvent: vi.fn(), commitPickBatch: vi.fn() }))
vi.mock('../../modules/Inventario/services/inventarioService', () => ({ saveInventorySession: vi.fn() }))
vi.mock('../../modules/Despacho/services/despachoService', () => ({ addOrderScan: vi.fn(), addFolioScan: vi.fn(), createFolioRemote: vi.fn(), folioSnapshotKey: (id) => `despacho:folio:${id}` }))
vi.mock('../../modules/Recepcion/services/recepcionService', () => ({ scanCode: vi.fn(), relocateScanEvents: vi.fn() }))

import api from './api'
import { startSession } from '../../modules/DropScan/services/dropscanService'
import { useOfflineStore } from '../stores/offlineStore'
import { addScanEvent } from '../../modules/Surtido/services/surtidoService'
import { syncOfflineQueue, syncModuleQueue } from './offlineSync'

const httpErr = (status, error = 'x') => Object.assign(new Error(error), { response: { status, data: { error } } })

const createItem = (overrides = {}) => ({
  id: 1,
  kind: 'create_session',
  tempSessionId: 'offline-100',
  empresa_id: 3,
  canal_id: 4,
  operadorPayload: { usuario_operador: 'Ana' },
  tarimaTempId: 'offline-t-100',
  timestamp: '2026-11-24T00:00:00.000Z',
  ...overrides,
})

const scanItem = (id, sessionId, codigo_guia, tarimaId) => ({
  id, kind: 'scan', sessionId, codigo_guia, tarimaId, timestamp: '2026-11-24T00:00:01.000Z',
})

const postedScans = () => api.post.mock.calls.map(([url, body]) => ({ url, ...body }))

describe('syncOfflineQueue with offline-created sessions', () => {
  let events

  beforeEach(() => {
    vi.clearAllMocks()
    events = []
    globalThis.window = {
      dispatchEvent: (e) => { events.push(e); return true },
    }
    globalThis.CustomEvent = class {
      constructor(type, init) { this.type = type; this.detail = init?.detail }
    }
    useOfflineStore.setState({ queue: [], sessionRemaps: {}, syncing: false, lastSyncError: null })
  })

  it('creates the session once, posts dependent scans with the real ids and emits a remap event', async () => {
    useOfflineStore.setState({
      queue: [
        createItem(),
        scanItem(2, 'offline-100', 'G1', 'offline-t-100'),
        scanItem(3, 'offline-100', 'G2', 'offline-t-100'),
      ],
    })
    const sesion = { id: 55, empresa_id: 3, canal_id: 4 }
    const tarima = { id: 77, codigo: 'T-77' }
    startSession.mockResolvedValue({ sesion, tarima_actual: tarima })
    api.post.mockResolvedValue({ data: {} })

    const result = await syncOfflineQueue()

    expect(startSession).toHaveBeenCalledTimes(1)
    expect(startSession).toHaveBeenCalledWith(3, 4, { usuario_operador: 'Ana' })
    expect(postedScans()).toEqual([
      { url: '/DropScan/sessions/55/scan', codigo_guia: 'G1', tarima_id: 77 },
      { url: '/DropScan/sessions/55/scan', codigo_guia: 'G2', tarima_id: 77 },
    ])
    expect(result.synced).toBe(2)
    expect(useOfflineStore.getState().queue).toEqual([])
    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('dropscan:session-remap')
    expect(events[0].detail).toEqual({ tempSessionId: 'offline-100', sesion, tarima })
  })

  it('rewrites the persisted queue immutably when the sync stops after the remap', async () => {
    const before = [
      createItem(),
      scanItem(2, 'offline-100', 'G1', 'offline-t-100'),
      scanItem(3, 'offline-100', 'G2', 'offline-t-100'),
    ]
    useOfflineStore.setState({ queue: before })
    startSession.mockResolvedValue({ sesion: { id: 55 }, tarima_actual: { id: 77 } })
    api.post.mockRejectedValueOnce(new Error('Network Error'))

    const result = await syncOfflineQueue()

    expect(result.failed).toBe(1)
    const queue = useOfflineStore.getState().queue
    expect(queue.map((i) => [i.id, i.sessionId, i.tarimaId])).toEqual([[2, 55, 77], [3, 55, 77]])
    expect(before[1].sessionId).toBe('offline-100')
  })

  it('skips and names every dependent when the session create is rejected with a 4xx', async () => {
    useOfflineStore.setState({
      queue: [
        createItem(),
        scanItem(2, 'offline-100', 'G1', 'offline-t-100'),
        scanItem(3, 'offline-100', 'G2', 'offline-t-100'),
        scanItem(4, 9, 'OTHER', 10),
      ],
    })
    startSession.mockRejectedValue(httpErr(400, 'Empresa inactiva'))
    api.post.mockResolvedValue({ data: {} })

    const result = await syncOfflineQueue()

    expect(result.skipped).toBe(2)
    expect(result.errors.some((e) => e.includes('G1'))).toBe(true)
    expect(result.errors.some((e) => e.includes('G2'))).toBe(true)
    expect(postedScans()).toEqual([{ url: '/DropScan/sessions/9/scan', codigo_guia: 'OTHER', tarima_id: 10 }])
    expect(useOfflineStore.getState().queue).toEqual([])
    expect(events.filter((e) => e.type === 'dropscan:session-remap')).toHaveLength(0)
  })

  it('keeps everything queued when the session create hits a network error', async () => {
    const queue = [createItem(), scanItem(2, 'offline-100', 'G1', 'offline-t-100')]
    useOfflineStore.setState({ queue })
    startSession.mockRejectedValue(new Error('Network Error'))

    const result = await syncOfflineQueue()

    expect(result.failed).toBe(1)
    expect(api.post).not.toHaveBeenCalled()
    expect(useOfflineStore.getState().queue).toEqual(queue)
  })

  it('processes session creates first and otherwise preserves FIFO order', async () => {
    useOfflineStore.setState({
      queue: [
        scanItem(1, 9, 'A', 10),
        createItem({ id: 2 }),
        scanItem(3, 'offline-100', 'B', 'offline-t-100'),
        scanItem(4, 9, 'C', 10),
      ],
    })
    startSession.mockResolvedValue({ sesion: { id: 55 }, tarima_actual: { id: 77 } })
    api.post.mockResolvedValue({ data: {} })

    await syncOfflineQueue()

    expect(startSession.mock.invocationCallOrder[0]).toBeLessThan(api.post.mock.invocationCallOrder[0])
    expect(postedScans().map((p) => p.codigo_guia)).toEqual(['A', 'B', 'C'])
  })

  it('remaps a scan enqueued with the temp id after the create already synced', async () => {
    useOfflineStore.setState({ queue: [createItem()], sessionRemaps: {} })
    startSession.mockResolvedValue({ sesion: { id: 55 }, tarima_actual: { id: 77 } })
    api.post.mockResolvedValue({ data: {} })
    await syncOfflineQueue()

    // Stale render closure: the tab still holds the temp ids
    useOfflineStore.getState().enqueue('offline-100', 'LATE', 'offline-t-100')
    await syncOfflineQueue()

    expect(startSession).toHaveBeenCalledTimes(1)
    expect(postedScans()).toEqual([{ url: '/DropScan/sessions/55/scan', codigo_guia: 'LATE', tarima_id: 77 }])
    expect(useOfflineStore.getState().queue).toEqual([])
  })

  it('resolves a temp-id scan already in the queue through the remap map instead of skipping it', async () => {
    useOfflineStore.setState({
      queue: [scanItem(5, 'offline-100', 'OLD', 'offline-t-100')],
      sessionRemaps: { 'offline-100': { sessionId: 55, tarimaTempId: 'offline-t-100', tarimaId: 77 } },
    })
    api.post.mockResolvedValue({ data: {} })

    const result = await syncOfflineQueue()

    expect(result.skipped).toBe(0)
    expect(postedScans()).toEqual([{ url: '/DropScan/sessions/55/scan', codigo_guia: 'OLD', tarima_id: 77 }])
  })

  it('sends a weight attached after the queue snapshot was taken', async () => {
    useOfflineStore.setState({ queue: [createItem(), scanItem(2, 'offline-100', 'G1', 'offline-t-100')] })
    startSession.mockImplementation(async () => {
      useOfflineStore.getState().setQueuedScanPeso(2, 1.5)
      return { sesion: { id: 55 }, tarima_actual: { id: 77 } }
    })
    api.post.mockResolvedValue({ data: {} })

    await syncOfflineQueue()

    expect(postedScans()).toEqual([{ url: '/DropScan/sessions/55/scan', codigo_guia: 'G1', tarima_id: 77, peso_kg: 1.5 }])
  })
})

describe('enqueueSessionCreate', () => {
  it('appends a create_session item to the queue', () => {
    useOfflineStore.setState({ queue: [] })
    const item = createItem()
    useOfflineStore.getState().enqueueSessionCreate(item)
    expect(useOfflineStore.getState().queue).toEqual([item])
  })
})

describe('sync hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    globalThis.window = { dispatchEvent: () => true }
    globalThis.CustomEvent = class {}
    useOfflineStore.setState({ queue: [], moduleQueue: [], sessionRemaps: {}, syncing: false, lastSyncError: null })
  })

  it('a 422 on a session A item continues with session B and keeps A items queued in order', async () => {
    useOfflineStore.setState({
      queue: [scanItem(1, 1, 'A1', 10), scanItem(2, 1, 'A2', 10), scanItem(3, 2, 'B1', 20)],
    })
    api.post.mockImplementation(async (url, body) => {
      if (body.codigo_guia === 'A1') throw httpErr(422, 'invalida')
      return { data: {} }
    })

    const result = await syncOfflineQueue()

    expect(postedScans().map((p) => p.codigo_guia)).toEqual(['A1', 'B1'])
    expect(result.synced).toBe(1)
    expect(result.failed).toBe(1)
    expect(useOfflineStore.getState().queue.map((i) => i.id)).toEqual([1, 2])
    expect(useOfflineStore.getState().lastSyncError).toContain('A1')
  })

  it('a 500 stops the loop and keeps everything', async () => {
    useOfflineStore.setState({ queue: [scanItem(1, 1, 'A1', 10), scanItem(2, 2, 'B1', 20)] })
    api.post.mockRejectedValue(httpErr(500, 'boom'))

    const result = await syncOfflineQueue()

    expect(api.post).toHaveBeenCalledTimes(1)
    expect(result.failed).toBe(1)
    expect(useOfflineStore.getState().queue).toHaveLength(2)
  })

  it('a network error stops the loop and keeps everything', async () => {
    useOfflineStore.setState({ queue: [scanItem(1, 1, 'A1', 10), scanItem(2, 2, 'B1', 20)] })
    api.post.mockRejectedValue(new Error('Network Error'))

    await syncOfflineQueue()

    expect(api.post).toHaveBeenCalledTimes(1)
    expect(useOfflineStore.getState().queue).toHaveLength(2)
  })

  it('a 401 stops the loop, keeps the queue and never touches the redirect', async () => {
    const pushed = []
    globalThis.window = { dispatchEvent: (e) => { pushed.push(e); return true }, history: { replaceState: vi.fn() } }
    useOfflineStore.setState({ queue: [scanItem(1, 1, 'A1', 10), scanItem(2, 2, 'B1', 20)] })
    api.post.mockRejectedValue(httpErr(401, 'expired'))

    const result = await syncOfflineQueue()

    expect(api.post).toHaveBeenCalledTimes(1)
    expect(result.errors[0]).toContain('sesión expirada')
    expect(useOfflineStore.getState().queue).toHaveLength(2)
    expect(pushed).toHaveLength(0)
    expect(globalThis.window.history.replaceState).not.toHaveBeenCalled()
  })

  it('keeps syncing true until the last parallel sync finishes', async () => {
    useOfflineStore.setState({
      queue: [scanItem(1, 1, 'A1', 10)],
      moduleQueue: [{ id: 5, type: 'surtido_event', payload: {} }],
    })
    let releaseScan
    api.post.mockImplementation(() => new Promise((resolve) => { releaseScan = () => resolve({ data: {} }) }))
    addScanEvent.mockResolvedValue({})

    const scanSync = syncOfflineQueue()
    await syncModuleQueue()

    // The module sync finished while the scan sync is still pending
    expect(useOfflineStore.getState().syncing).toBe(true)
    releaseScan()
    await scanSync
    expect(useOfflineStore.getState().syncing).toBe(false)
  })

  it('reports a dropped 4xx module item in errors and keeps going', async () => {
    useOfflineStore.setState({
      moduleQueue: [
        { id: 1, type: 'surtido_event', payload: {} },
        { id: 2, type: 'surtido_event', payload: {} },
      ],
    })
    addScanEvent.mockRejectedValueOnce(httpErr(422, 'bad')).mockResolvedValueOnce({})

    const result = await syncModuleQueue()

    expect(result.synced).toBe(1)
    expect(result.failed).toBe(1)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain('surtido_event')
    expect(useOfflineStore.getState().moduleQueue).toEqual([])
  })

  it('keeps module items on a 5xx and reports the error', async () => {
    useOfflineStore.setState({ moduleQueue: [{ id: 1, type: 'surtido_event', payload: {} }, { id: 2, type: 'surtido_event', payload: {} }] })
    addScanEvent.mockRejectedValue(httpErr(503, 'down'))

    const result = await syncModuleQueue()

    expect(addScanEvent).toHaveBeenCalledTimes(1)
    expect(result.errors).toHaveLength(1)
    expect(useOfflineStore.getState().moduleQueue).toHaveLength(2)
  })
})
