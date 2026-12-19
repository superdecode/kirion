import api from '../../../core/services/api'
import { cachedGet } from '../../../core/offline/cachedGet'
import {
  getOutboundList as getOutboundListFromSheets,
  getOutboundDetail as getOutboundDetailFromSheets,
  getOutboundBatchByDate as getOutboundBatchByDateFromSheets,
} from '../../WmsHub/services/googleSheetsService'

export const getRecords = (payload) => {
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload?.records)) return payload.records
  if (Array.isArray(payload?.data)) return payload.data
  if (Array.isArray(payload?.data?.records)) return payload.data.records
  return []
}

export const getOutboundList = (opts) => getOutboundListFromSheets(opts)

export const getOutboundDetail = (orderNo) => getOutboundDetailFromSheets(orderNo)

export const getOutboundBatchByDate = (dateKey) => getOutboundBatchByDateFromSheets(dateKey)

export const getScanSessions = (params) =>
  api.get('/wmshub/scan-sessions', { params }).then(r => r.data)

export const createScanSession = (body) =>
  api.post('/wmshub/scan-session', body).then(r => r.data)

export const updateScanSession = (id, body) =>
  api.put(`/wmshub/scan-session/${id}`, body).then(r => r.data)

export const deleteScanSession = (id) =>
  api.delete(`/wmshub/scan-session/${id}`).then(r => r.data)

export const addScanEvent = (body) =>
  api.post('/wmshub/scan-event', body).then(r => r.data)

export const addManualScanEvent = (body) =>
  api.post('/wmshub/scan-event/manual', body).then(r => r.data)

export const updateScanEvent = (id, body) =>
  api.put(`/wmshub/scan-event/${id}`, body).then(r => r.data)

export const deleteScanEvent = (id) =>
  api.delete(`/wmshub/scan-event/${id}`).then(r => r.data)

// Guards against callers passing a JS null/undefined sessionId through a template
// literal, which silently becomes the literal string "null"/"undefined" in the URL
// and turns into a 500 server-side (malformed UUID) instead of failing locally.
export const getScanSession = (id, options = {}) => {
  if (!id || id === 'null' || id === 'undefined') {
    return Promise.reject(new Error(`getScanSession: invalid session id "${id}"`))
  }
  return api.get(`/wmshub/scan-session/${id}`, options).then(r => r.data)
}

export const clearSessionEvents = (id) =>
  api.delete(`/wmshub/scan-session/${id}/events`).then(r => r.data)

// Batched session+event detail for bulk exports in Registros — one request instead of
// one getScanSession call per selected row (see export-detail route for why).
export const getScanSessionsExportDetail = (ids) =>
  api.post('/wmshub/scan-sessions/export-detail', { ids }, { timeout: 120000 }).then(r => r.data)

// Surtidores
export const getSurtidores = () =>
  api.get('/wmshub/surtidores').then(r => r.data)

export const createSurtidor = (body) =>
  api.post('/wmshub/surtidores', body).then(r => r.data)

export const updateSurtidor = (id, body) =>
  api.put(`/wmshub/surtidores/${id}`, body).then(r => r.data)

export const deleteSurtidor = (id) =>
  api.delete(`/wmshub/surtidores/${id}`).then(r => r.data)

// Also used as a react-query queryFn: only an explicit forceFresh flag is read.
export const getManualEntryReasons = (opts) =>
  cachedGet(
    'surtido:razones',
    () => api.get('/wmshub/manual-entry-reasons').then(r => r.data),
    { forceFresh: opts?.forceFresh === true },
  )

export const createManualEntryReason = (body) =>
  api.post('/wmshub/manual-entry-reasons', body).then(r => r.data)

export const updateManualEntryReason = (id, body) =>
  api.put(`/wmshub/manual-entry-reasons/${id}`, body).then(r => r.data)

export const deleteManualEntryReason = (id) =>
  api.delete(`/wmshub/manual-entry-reasons/${id}`).then(r => r.data)

// Order tracking
const ORDER_TRACKING_CACHE_KEY = 'kirion_surtido_order_tracking_v1'
// Optional { days, include } limits the list to recent activity (plus one order). Read only
// those two keys: react-query passes its own context object when this is used as a queryFn.
export const getOrderTracking = async (opts) => {
  const params = {}
  if (Number.isFinite(opts?.days) && opts.days > 0) params.days = opts.days
  if (typeof opts?.include === 'string' && opts.include) params.include = opts.include
  try {
    const data = await api.get('/wmshub/order-tracking', { params }).then(r => r.data)
    try { localStorage.setItem(ORDER_TRACKING_CACHE_KEY, JSON.stringify({ ts: Date.now(), data })) } catch {}
    return data
  } catch (error) {
    try {
      const cached = JSON.parse(localStorage.getItem(ORDER_TRACKING_CACHE_KEY) || 'null')
      if (cached?.data?.data && Array.isArray(cached.data.data)) return { ...cached.data, offline: true }
    } catch {}
    throw error
  }
}

export const getOrderTrackingByOBC = (obc) =>
  api.get(`/wmshub/order-tracking/${encodeURIComponent(obc)}`).then(r => r.data)

export const upsertOrderTracking = (obc, body) =>
  api.put(`/wmshub/order-tracking/${encodeURIComponent(obc)}`, body).then(r => r.data)

export const bulkUpsertOrderTracking = (body) =>
  api.post('/wmshub/order-tracking/bulk', body).then(r => r.data)

export const forceValidateOrder = (obc, body) =>
  api.post(`/wmshub/force-validate/${encodeURIComponent(obc)}`, body).then(r => r.data)

export const bulkForceValidateOrders = (body) =>
  api.post('/wmshub/force-validate/bulk', body).then(r => r.data)

// Box status per caja
export const getBoxStatus = (obc) =>
  api.get(`/wmshub/box-status/${encodeURIComponent(obc)}`).then(r => r.data)

export const updateBoxStatus = (obc, code, estado, notas) =>
  api.patch(`/wmshub/box-status/${encodeURIComponent(obc)}/${encodeURIComponent(code)}`, { estado, notas }).then(r => r.data)

export const getBoxIncidents = (obc) =>
  api.get(`/wmshub/box-status-incidents/${encodeURIComponent(obc)}`).then(r => r.data)

export const getBoxStatusDetail = (obc) =>
  api.get(`/wmshub/box-status-detail/${encodeURIComponent(obc)}`).then(r => r.data)

export const getOrderLogs = (obc) =>
  api.get(`/wmshub/order-logs/${encodeURIComponent(obc)}`).then(r => r.data)

export const getScanOperators = () =>
  api.get('/wmshub/scan-operators').then(r => r.data)

// Validación por lote
export const commitPickBatch = (body) =>
  api.post('/wmshub/pick-batch/commit', body, { timeout: 120000 }).then(r => r.data)

// Revision previa del lote contra el servidor (no guarda nada).
export const verifyPickBatch = (body) =>
  api.post('/wmshub/pick-batch/verificar', body, { timeout: 60000 }).then(r => r.data)

// Estado de validación de las órdenes del pool: cuáles ya están cerradas.
export const getOrdersValidationState = (obcs) =>
  api.post('/wmshub/pick-batch/estado-ordenes', { obcs }).then(r => r.data)

// Traza de un escaneo rechazado, best-effort: no bloquea el escaneo si falla.
export const reportPickRejection = (body) =>
  api.post('/wmshub/pick-batch/rejection', body).catch(() => {})

export const getPickBatches = (params) =>
  api.get('/wmshub/pick-batch', { params }).then(r => r.data)

export const getPickBatch = (id) =>
  api.get(`/wmshub/pick-batch/${id}`).then(r => r.data)

export const deletePickBatchTarima = (id, tarimaRef) =>
  api.delete(`/wmshub/pick-batch/${id}/tarima/${encodeURIComponent(tarimaRef)}`).then(r => r.data)

const postSurtidoImport = (action, payload) =>
  api.post(`/wmshub/surtido-import/${action}`, payload, { timeout: 120000 }).then((response) => response.data.data)

export const previewSurtidoImport = (payload) => postSurtidoImport('preview', payload)
export const commitSurtidoImport = (payload) => postSurtidoImport('commit', payload)

// Olas de surtido consolidado
export const getPickWaves = () => api.get('/wmshub/pick-waves').then(r => r.data)
export const createPickWaves = (waves) => api.post('/wmshub/pick-waves', { waves }).then(r => r.data)
export const assignPickWave = (id, surtidorId) => api.patch(`/wmshub/pick-waves/${id}`, { surtidor_id: surtidorId }).then(r => r.data)
export const releasePickWave = (id, obc) => api.delete(`/wmshub/pick-waves/${id}`, { params: obc ? { obc } : {} }).then(r => r.data)
export const getBoxLocations = (codes) => api.post('/wmshub/box-locations', { codes }).then(r => r.data)
