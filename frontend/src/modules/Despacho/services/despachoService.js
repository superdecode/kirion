import api from '../../../core/services/api'
import { cachedGet, readSnapshot, writeSnapshot } from '../../../core/offline/cachedGet'
import { onlyWhenOffline } from '../../../core/offline/offlineOnly'
import { tr } from '../../../core/utils/tr'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { buildOfflineFolio, isOfflineFolioId } from '../utils/offlineFolio'
import { withBareSalida } from '../import/salidaDate'
import {
  getOutboundList as getOutboundListFromSheets,
  findOrderByBarcode as findOrderByBarcodeFromSheets,
  findAllOrdersByBarcode as findAllOrdersByBarcodeFromSheets,
} from '../../WmsHub/services/googleSheetsService'

export const getOutboundList = () => getOutboundListFromSheets()
export const findOrderByBarcode = (barcode) => findOrderByBarcodeFromSheets(barcode)
export const findAllOrdersByBarcode = (barcode) => findAllOrdersByBarcodeFromSheets(barcode)

export const getOrdenesDispatch = () =>
  api.get('/despacho/folios/ordenes-dispatch').then(r => r.data)

/** Registros de validacion de Surtido de una orden (escaneos validos y rechazos), consultados desde Despacho. */
export const getSurtidoValidacion = (obc) =>
  api.get(`/despacho/surtido-validacion/${encodeURIComponent(obc)}`).then(r => r.data)

export const cancelDispatchOrder = (body) =>
  api.post('/despacho/folios/ordenes/cancelar', body).then(r => r.data)

const FOLIOS_KEY = 'despacho:folios'
const CONDUCTORES_KEY = 'despacho:conductores'
const UNIDADES_KEY = 'despacho:unidades'
export const folioSnapshotKey = (id) => `despacho:folio:${id}`
const folioScansSnapshotKey = (id) => `despacho:folio-scans:${id}`

/** Thrown instead of calling the API with the id of a folio not yet synced. */
export class OfflineFolioError extends Error {
  constructor() {
    super(tr('desp.offline.folioNeedsConnection'))
    this.name = 'OfflineFolioError'
    this.code = 'OFFLINE_FOLIO'
  }
}

/** Wraps a server-only call whose first argument is the folio id. */
const serverOnly = (fn) => (id, ...rest) => {
  if (isOfflineFolioId(id)) return Promise.reject(new OfflineFolioError())
  return fn(id, ...rest)
}

const hasParams = (params) =>
  !!params && Object.values(params).some((v) => v !== undefined && v !== null && v !== '')

// Only the unfiltered list shares the snapshot written by prepararTurno.
export const getFolios = (params) => {
  const fetcher = () => api.get('/despacho/folios', { params }).then(r => r.data)
  return hasParams(params) ? fetcher() : cachedGet(FOLIOS_KEY, fetcher, onlyWhenOffline())
}

/** Online-only create: never queues. */
export const createFolioRemote = (body) =>
  api.post('/despacho/folios', body).then(r => r.data)

async function createFolioOffline(body) {
  const [conductores, unidades] = await Promise.all([
    readSnapshot(CONDUCTORES_KEY).catch(() => undefined),
    readSnapshot(UNIDADES_KEY).catch(() => undefined),
  ])
  const created = buildOfflineFolio(body, {
    conductores: conductores?.conductores,
    unidades: unidades?.unidades,
  })
  const tempFolioId = created.folio.id
  // Without the snapshot the temp folio could not be reopened, so a failed
  // write aborts before anything is queued.
  await writeSnapshot(folioSnapshotKey(tempFolioId), { folio: created.folio, orders: created.orders })
  useOfflineStore.getState().enqueueModule({
    type: 'despacho_create_folio',
    payload: { tempFolioId, body },
  })
  return created
}

/**
 * Creates a folio. Offline (store status, or the request never reached the
 * server) it returns a temp `offline-f-<ts>` folio and queues the create.
 * A server answer (4xx/5xx) is always rethrown, never queued.
 */
export async function createFolio(body) {
  if (useOfflineStore.getState().status === 'offline') return createFolioOffline(body)
  try {
    return await createFolioRemote(body)
  } catch (err) {
    if (err?.response) throw err
    return createFolioOffline(body)
  }
}

export async function getFolio(id) {
  if (isOfflineFolioId(id)) {
    const snap = await readSnapshot(folioSnapshotKey(id))
    if (!snap) throw new OfflineFolioError()
    return snap
  }
  return cachedGet(folioSnapshotKey(id), () => api.get(`/despacho/folios/${id}`).then(r => r.data), onlyWhenOffline())
}

export const getFolioLogs = serverOnly((id) =>
  api.get(`/despacho/folios/${id}/logs`).then(r => r.data))

export const updateFolio = serverOnly((id, body) =>
  api.put(`/despacho/folios/${id}`, body).then(r => r.data))

export const addOrder = serverOnly((id, body) =>
  api.post(`/despacho/folios/${id}/orders`, body).then(r => r.data))

export const updateOrder = serverOnly((id, orderId, body) =>
  api.put(`/despacho/folios/${id}/orders/${orderId}`, body).then(r => r.data))

export const removeOrder = serverOnly((id, orderId) =>
  api.delete(`/despacho/folios/${id}/orders/${orderId}`).then(r => r.data))

export const removeDestinationOrder = serverOnly((id, orderId) =>
  api.delete(`/despacho/folios/${id}/destination-orders/${orderId}`).then(r => r.data))

export const addOrderScan = serverOnly((id, orderId, body) =>
  api.post(`/despacho/folios/${id}/orders/${orderId}/scans`, body).then(r => r.data))

export const deleteLastOrderScan = serverOnly((id, orderId) =>
  api.delete(`/despacho/folios/${id}/orders/${orderId}/scans/last`).then(r => r.data))

export const cerrarFolio = serverOnly((id) =>
  api.post(`/despacho/folios/${id}/cerrar`).then(r => r.data))

export const reabrirFolio = serverOnly((id) =>
  api.post(`/despacho/folios/${id}/reabrir`).then(r => r.data))

export const cancelarFolio = serverOnly((id) =>
  api.post(`/despacho/folios/${id}/cancelar`).then(r => r.data))

export const deleteFolio = serverOnly((id) =>
  api.delete(`/despacho/folios/${id}`).then(r => r.data))

export const getConductores = () =>
  cachedGet(CONDUCTORES_KEY, () => api.get('/despacho/catalogs/conductores').then(r => r.data))

export const createConductor = (body) =>
  api.post('/despacho/catalogs/conductores', body).then(r => r.data)

export const updateConductor = (id, body) =>
  api.put(`/despacho/catalogs/conductores/${id}`, body).then(r => r.data)

export const deleteConductor = (id) =>
  api.delete(`/despacho/catalogs/conductores/${id}`).then(r => r.data)

export const getUnidades = () =>
  cachedGet(UNIDADES_KEY, () => api.get('/despacho/catalogs/unidades').then(r => r.data))

export const createUnidad = (body) =>
  api.post('/despacho/catalogs/unidades', body).then(r => r.data)

export const updateUnidad = (id, body) =>
  api.put(`/despacho/catalogs/unidades/${id}`, body).then(r => r.data)

export const deleteUnidad = (id) =>
  api.delete(`/despacho/catalogs/unidades/${id}`).then(r => r.data)

// Folio-level scans (por_destino)
// A temp folio has no server scans yet: its offline scans live in the queue.
export const getFolioScans = (id) => {
  if (isOfflineFolioId(id)) return Promise.resolve({ scans: [] })
  return cachedGet(folioScansSnapshotKey(id), () => api.get(`/despacho/folios/${id}/scans`).then(r => r.data), onlyWhenOffline())
}

// Few-byte probe of what OTHER operators did on this folio (count + digest).
export const getFolioScansPulse = (id) => api.get(`/despacho/folios/${id}/scans/pulse`).then(r => r.data)

export const addFolioScan = serverOnly((id, body) =>
  api.post(`/despacho/folios/${id}/scans`, body).then(r => r.data))

export const deleteFolioScan = serverOnly((id, scanId) =>
  api.delete(`/despacho/folios/${id}/scans/${scanId}`).then(r => r.data))

export const moveFolioScanTarima = serverOnly((id, scanId, body) =>
  api.patch(`/despacho/folios/${id}/scans/${scanId}/tarima`, body).then(r => r.data))

export const setFolioScanSku = serverOnly((id, scanId, body) =>
  api.patch(`/despacho/folios/${id}/scans/${scanId}/sku`, body).then(r => r.data))

export const setOrderScanSku = serverOnly((id, orderId, scanId, body) =>
  api.patch(`/despacho/folios/${id}/orders/${orderId}/scans/${scanId}/sku`, body).then(r => r.data))

export const bulkAddOrders = serverOnly((id, orders) =>
  api.post(`/despacho/folios/${id}/orders/bulk`, { orders }).then(r => r.data))

// Import of folios captured outside the system. A 5000-row file needs far more
// than the default timeout.
const IMPORT_TIMEOUT_MS = 120000

const postImport = (step, payload) =>
  api.post(`/despacho/folios/import/${step}`, withBareSalida(payload), { timeout: IMPORT_TIMEOUT_MS }).then(r => r.data.data)

export const previewDespachoImport = (payload) => postImport('preview', payload)

export const commitDespachoImport = (payload) => postImport('commit', payload)
