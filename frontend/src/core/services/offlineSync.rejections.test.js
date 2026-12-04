import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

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
vi.mock('../offline/kvStore', async (importOriginal) => {
  const kv = await importOriginal()
  return { ...kv, kvDel: vi.fn(kv.kvDel) }
})

import api from './api'
import { useOfflineStore } from '../stores/offlineStore'
import { useDeadLetterStore } from '../stores/deadLetterStore'
import { addFolioScan, createFolioRemote } from '../../modules/Despacho/services/despachoService'
import { startSession } from '../../modules/DropScan/services/dropscanService'
import { kvDel } from '../offline/kvStore'
import * as kv from '../offline/kvStore'
import { setCurrentOwnerGetter } from '../offline/currentOwner'
import { syncModuleQueue, syncOfflineQueue } from './offlineSync'
import { isRejectedFolio } from '../../modules/Despacho/utils/offlineFolio'
import { isRejectedSession } from '../../modules/DropScan/utils/offlineSession'

const TEMP = 'offline-f-100'
const body = { tipo: 'por_destino', orders: [] }
const httpErr = (status, data) => Object.assign(new Error(data?.error || 'x'), { response: { status, data } })
const folioScan = (id, code) => ({ id, type: 'despacho_folio_scan', payload: { folioId: TEMP, body: { codigo_caja: code } } })
const base = { moduleQueue: [], queue: [], folioRemaps: {}, sessionRemaps: {}, rejectedFolios: {}, rejectedSessions: {}, syncing: false, lastSyncError: null, queueOwner: null }

const letters = () => useDeadLetterStore.getState().letters

describe('rejections go to dead letters', () => {
  let events
  beforeEach(async () => {
    vi.clearAllMocks()
    events = []
    globalThis.window = { dispatchEvent: (e) => { events.push(e); return true } }
    globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail } }
    useOfflineStore.setState({ ...base })
    await useDeadLetterStore.getState().clear()
  })

  afterEach(() => {
    setCurrentOwnerGetter(null)
    vi.restoreAllMocks()
  })

  it.each([
    ['DropScan', 'queue', { id: 8, kind: 'scan', sessionId: 12, codigo_guia: 'G8', tarimaId: 4 }, syncOfflineQueue],
    ['modules', 'moduleQueue', { id: 9, type: 'surtido_event', payload: { a: 1 } }, syncModuleQueue],
  ])('keeps a rejected %s item queued until the archive confirms the write', async (_name, key, item, sync) => {
    const { addScanEvent } = await import('../../modules/Surtido/services/surtidoService')
    if (key === 'queue') api.post.mockRejectedValueOnce(httpErr(404, { error: 'no existe' }))
    else addScanEvent.mockRejectedValueOnce(httpErr(422, { error: 'invalido' }))
    useOfflineStore.setState({ [key]: [item] })

    let confirm
    const archive = vi.spyOn(kv, 'kvSet')
      .mockReturnValueOnce(new Promise((resolve) => { confirm = resolve }))
    const replay = sync()
    await vi.waitFor(() => expect(archive).toHaveBeenCalled())
    try {
      expect(useOfflineStore.getState()[key]).toEqual([item])
    } finally {
      confirm(false)
      await replay
    }
    expect(useOfflineStore.getState()[key]).toEqual([item])
    expect((await replay).errors).toContainEqual(expect.stringMatching(/guardar.*pendiente/i))
    expect(useOfflineStore.getState().lastSyncError).toMatch(/guardar.*pendiente/i)
  })

  it.each([
    ['DropScan', 'queue', { id: 8, kind: 'scan', sessionId: 12, codigo_guia: 'G8', tarimaId: 4 }, syncOfflineQueue],
    ['modules', 'moduleQueue', { id: 9, type: 'surtido_event', payload: { a: 1 } }, syncModuleQueue],
  ])('releases syncing and allows retry when the %s startup write throws', async (_name, key, item, sync) => {
    const { addScanEvent } = await import('../../modules/Surtido/services/surtidoService')
    api.post.mockResolvedValue({ data: {} })
    addScanEvent.mockResolvedValue({})
    const owner = { tenantId: 'acme', userId: 1 }
    setCurrentOwnerGetter(() => owner)
    useOfflineStore.setState({ [key]: [item] })
    const write = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new Error('QuotaExceededError')
    })

    expect(await sync()).toMatchObject({ synced: 0, failed: 1, errors: [expect.stringContaining('QuotaExceededError')] })
    expect(write).toHaveBeenCalled()
    expect(useOfflineStore.getState().syncing).toBe(false)
    expect(useOfflineStore.getState()[key]).toEqual([{ ...item, owner }])
    expect((await sync()).synced).toBe(1)
    expect(useOfflineStore.getState().syncing).toBe(false)
  })

  it('409 on folio create keeps the dependent scans in deadLetters and emits the event', async () => {
    useOfflineStore.setState({
      moduleQueue: [
        { id: 1, type: 'despacho_create_folio', payload: { tempFolioId: TEMP, body } },
        folioScan(2, 'A'),
        folioScan(3, 'B'),
      ],
    })
    createFolioRemote.mockRejectedValue(httpErr(409, { error: 'ya en folio', code: 'ORDER_ALREADY_IN_ACTIVE_FOLIO', folio_numero: 'F-9', codes: ['O1'] }))
    await syncModuleQueue()
    const s = useOfflineStore.getState()
    expect(s.moduleQueue).toEqual([])
    expect(letters().map((l) => l.type).sort()).toEqual(['despacho_create_folio', 'despacho_folio_scan', 'despacho_folio_scan'])
    expect(letters().every((l) => l.reason.includes('ya en folio'))).toBe(true)
    expect(isRejectedFolio(s, TEMP)).toBe(true)
    expect(s.rejectedFolios[TEMP]).toContain('ya en folio')
    expect(s.lastSyncError).toBe('3 elementos descartados, revisa pendientes rechazados')
    const ev = events.find((e) => e.type === 'despacho:folio-rejected')
    expect(ev.detail).toMatchObject({ tempFolioId: TEMP, existingFolioNumero: 'F-9' })
    expect(addFolioScan).not.toHaveBeenCalled()
  })

  it('a plain 4xx on a scan is dead-lettered with its reason', async () => {
    useOfflineStore.setState({ moduleQueue: [{ id: 5, type: 'surtido_event', payload: { a: 1 } }] })
    const { addScanEvent } = await import('../../modules/Surtido/services/surtidoService')
    addScanEvent.mockRejectedValue(httpErr(422, { error: 'invalido' }))
    await syncModuleQueue()
    const s = useOfflineStore.getState()
    expect(s.moduleQueue).toEqual([])
    expect(letters()).toHaveLength(1)
    expect(letters()[0]).toMatchObject({ id: 5, type: 'surtido_event', payload: { a: 1 } })
    expect(letters()[0].reason).toContain('invalido')
  })

  it('deletes the temp folio snapshot after a successful create', async () => {
    useOfflineStore.setState({ moduleQueue: [{ id: 1, type: 'despacho_create_folio', payload: { tempFolioId: TEMP, body } }] })
    createFolioRemote.mockResolvedValue({ folio: { id: 77, folio_numero: 'F-1' } })
    await syncModuleQueue()
    expect(kvDel).toHaveBeenCalledWith(`snap:despacho:folio:${TEMP}`)
  })

  it('create_session rejected: tab flagged, create and scans dead-lettered, event emitted', async () => {
    useOfflineStore.setState({
      queue: [
        { id: 1, kind: 'create_session', tempSessionId: 'offline-9', empresa_id: 1, canal_id: 2, operadorPayload: {}, tarimaTempId: 'offline-t-9' },
        { id: 2, kind: 'scan', sessionId: 'offline-9', codigo_guia: 'G1', tarimaId: 'offline-t-9' },
      ],
    })
    startSession.mockRejectedValue(httpErr(409, { error: 'MAX_ACTIVE_SESSIONS' }))
    await syncOfflineQueue()
    const s = useOfflineStore.getState()
    expect(s.queue).toEqual([])
    expect(letters().map((l) => l.type).sort()).toEqual(['dropscan_create_session', 'dropscan_scan'])
    expect(isRejectedSession(s, 'offline-9')).toBe(true)
    expect(events.find((e) => e.type === 'dropscan:session-rejected').detail).toMatchObject({ tempSessionId: 'offline-9' })
    expect(s.lastSyncError).toContain('2 elementos descartados, revisa pendientes rechazados')
  })

  it('dead session scans (404) are dead-lettered', async () => {
    useOfflineStore.setState({ queue: [{ id: 3, kind: 'scan', sessionId: 12, codigo_guia: 'G', tarimaId: 4 }] })
    api.post.mockRejectedValue(httpErr(404, { error: 'no existe' }))
    await syncOfflineQueue()
    const s = useOfflineStore.getState()
    expect(s.queue).toEqual([])
    expect(letters()[0]).toMatchObject({ type: 'dropscan_scan' })
  })
})

describe('store guards', () => {
  beforeEach(() => { useOfflineStore.setState({ ...base }); useDeadLetterStore.setState({ letters: [], lost: 0 }) })

  it('enqueueModule never queues a scan for a rejected temp folio', () => {
    useOfflineStore.setState({ rejectedFolios: { [TEMP]: 'x' } })
    useOfflineStore.getState().enqueueModule({ type: 'despacho_folio_scan', payload: { folioId: TEMP, body: { codigo_caja: 'Z' } } })
    const s = useOfflineStore.getState()
    expect(s.moduleQueue).toEqual([])
    expect(letters()).toHaveLength(1)
  })

  it('marking a rejection stamps its time and prunes entries older than 14 days', () => {
    const old = Date.now() - 15 * 24 * 60 * 60 * 1000
    useOfflineStore.setState({ rejectedFolios: { 'offline-f-old': 'x' }, rejectionTimes: { 'offline-f-old': old } })
    useOfflineStore.getState().markFolioRejected('offline-f-new', 'y')
    const s = useOfflineStore.getState()
    expect(s.rejectedFolios['offline-f-old']).toBeUndefined()
    expect(s.rejectedFolios['offline-f-new']).toBe('y')
    expect(typeof s.rejectionTimes['offline-f-new']).toBe('number')
  })

  it('caps dead letters at 500 and clearDeadLetters empties', async () => {
    for (let i = 0; i < 505; i++) await useOfflineStore.getState().addDeadLetter({ id: i, type: 't', payload: {}, reason: 'r', at: i })
    expect(letters()).toHaveLength(500)
    expect(letters()[0].id).toBe(5)
    expect(useDeadLetterStore.getState().lost).toBe(5)
    await useOfflineStore.getState().clearDeadLetters()
    expect(letters()).toEqual([])
  })
})
