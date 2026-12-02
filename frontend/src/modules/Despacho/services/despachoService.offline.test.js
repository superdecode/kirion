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

vi.mock('../../../core/services/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('../../WmsHub/services/googleSheetsService', () => ({
  getOutboundList: vi.fn(),
  findOrderByBarcode: vi.fn(),
  findAllOrdersByBarcode: vi.fn(),
}))

import api from '../../../core/services/api'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { readSnapshot, writeSnapshot } from '../../../core/offline/cachedGet'
import {
  getFolio, getFolios, getConductores, getUnidades, getFolioScans,
  createFolio, cerrarFolio, addFolioScan, addOrderScan,
} from './despachoService'

const networkError = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })
const httpErr = (status) => Object.assign(new Error('x'), { response: { status, data: { error: 'x' } } })

const body = {
  tipo: 'por_destino',
  conductor_id: 'c1',
  unidad_id: 'u1',
  fecha_salida: '2026-11-25',
  destino: 'MTY',
  orders: [{ outbound_order_no: 'OBC1', bultos: 0 }],
}

beforeEach(() => {
  vi.clearAllMocks()
  useOfflineStore.setState({ status: 'online', moduleQueue: [], folioRemaps: {} })
})

describe('despacho reads offline', () => {
  it('getFolio returns the prepared snapshot when the network fails', async () => {
    useOfflineStore.setState({ status: 'offline' })
    const detail = { folio: { id: 'F1', folio_numero: 'D-1' }, orders: [] }
    await writeSnapshot('despacho:folio:F1', detail)
    api.get.mockRejectedValue(networkError())
    await expect(getFolio('F1')).resolves.toEqual(detail)
    expect(api.get).toHaveBeenCalledWith('/despacho/folios/F1')
  })

  it('getFolio of a temp id reads only the snapshot and throws when missing', async () => {
    await writeSnapshot('despacho:folio:offline-f-5', { folio: { id: 'offline-f-5' }, orders: [] })
    await expect(getFolio('offline-f-5')).resolves.toMatchObject({ folio: { id: 'offline-f-5' } })
    await expect(getFolio('offline-f-6')).rejects.toMatchObject({ code: 'OFFLINE_FOLIO' })
    expect(api.get).not.toHaveBeenCalled()
  })

  it('folios list and catalogs fall back to the prepararTurno keys', async () => {
    await writeSnapshot('despacho:folios', { folios: [{ id: 'F1' }] })
    await writeSnapshot('despacho:conductores', { conductores: [{ id: 'c1' }] })
    await writeSnapshot('despacho:unidades', { unidades: [{ id: 'u1' }] })
    api.get.mockRejectedValue(networkError())
    // Online the unfiltered list must not show an old snapshot; offline it does.
    await expect(getFolios({})).rejects.toThrow('Network Error')
    useOfflineStore.setState({ status: 'offline' })
    await expect(getFolios({})).resolves.toEqual({ folios: [{ id: 'F1' }] })
    await expect(getConductores()).resolves.toEqual({ conductores: [{ id: 'c1' }] })
    await expect(getUnidades()).resolves.toEqual({ unidades: [{ id: 'u1' }] })
  })

  it('getFolioScans of a temp folio is empty without a request', async () => {
    await expect(getFolioScans('offline-f-1')).resolves.toEqual({ scans: [] })
    expect(api.get).not.toHaveBeenCalled()
  })
})

describe('createFolio offline', () => {
  it('returns a temp folio, writes its snapshot and enqueues the create exactly once', async () => {
    useOfflineStore.setState({ status: 'offline' })
    await writeSnapshot('despacho:conductores', { conductores: [{ id: 'c1', nombre: 'Luis' }] })

    const created = await createFolio(body)

    expect(api.post).not.toHaveBeenCalled()
    expect(created.folio.id).toMatch(/^offline-f-\d+$/)
    expect(created.folio).toMatchObject({
      tipo: 'por_destino', estado: 'borrador', destino: 'MTY', conductor_nombre: 'Luis',
    })
    expect(created.folio.folio_numero).toBe(created.folio.id.replace('offline-f-', 'OFF-'))
    expect(created.orders).toHaveLength(1)

    const snap = await readSnapshot(`despacho:folio:${created.folio.id}`)
    expect(snap.folio.id).toBe(created.folio.id)
    expect(snap.orders[0].outbound_order_no).toBe('OBC1')

    const queue = useOfflineStore.getState().moduleQueue
    expect(queue).toHaveLength(1)
    expect(queue[0]).toMatchObject({
      type: 'despacho_create_folio',
      payload: { tempFolioId: created.folio.id, body },
    })
  })

  it('goes offline when the POST never reaches the server', async () => {
    api.post.mockRejectedValue(networkError())
    const created = await createFolio(body)
    expect(created.folio.id).toMatch(/^offline-f-/)
    expect(useOfflineStore.getState().moduleQueue).toHaveLength(1)
  })

  it.each([400, 409, 500])('rethrows a server %s and queues nothing', async (status) => {
    api.post.mockRejectedValue(httpErr(status))
    await expect(createFolio(body)).rejects.toMatchObject({ response: { status } })
    expect(useOfflineStore.getState().moduleQueue).toEqual([])
  })

  it('returns the server response online', async () => {
    api.post.mockResolvedValue({ data: { folio: { id: 'R1' }, orders_added: 1 } })
    await expect(createFolio(body)).resolves.toEqual({ folio: { id: 'R1' }, orders_added: 1 })
    expect(useOfflineStore.getState().moduleQueue).toEqual([])
  })
})

describe('server-only actions with a temp folio id', () => {
  it('reject without calling the API', async () => {
    await expect(cerrarFolio('offline-f-1')).rejects.toMatchObject({ code: 'OFFLINE_FOLIO' })
    await expect(addFolioScan('offline-f-1', {})).rejects.toMatchObject({ code: 'OFFLINE_FOLIO' })
    await expect(addOrderScan('offline-f-1', 'o1', {})).rejects.toMatchObject({ code: 'OFFLINE_FOLIO' })
    expect(api.post).not.toHaveBeenCalled()
  })
})
