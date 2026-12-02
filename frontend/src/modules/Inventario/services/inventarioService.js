import api from '../../../core/services/api'
import { getInventoryList } from '../../WmsHub/services/googleSheetsService'
import { getUbicaciones, getUbicacionesSnapshot } from '../../WmsHub/services/wmsHubService'
import { cachedGet, readSnapshot } from '../../../core/offline/cachedGet'
import { onlyWhenOffline } from '../../../core/offline/offlineOnly'

// Persisted so scanning still matches stock and locations after an offline reload.
export const getBoxStock = ({ forceFresh = false } = {}) =>
  cachedGet('inventario:box-stock', () => getInventoryList({ forceFresh }), onlyWhenOffline({ forceFresh }))

const ALL_UBICACIONES_KEY = 'inventario:ubicaciones-all'

export const getInventarioUbicaciones = async ({ forceFresh = false } = {}) => {
  // A forced download also stores the full catalog: offline there is no server
  // search to resolve codes outside the short list used by the screen.
  if (forceFresh) {
    await cachedGet(ALL_UBICACIONES_KEY, () => getUbicacionesSnapshot('inventario'), { forceFresh })
  }
  return cachedGet('inventario:ubicaciones', () => getUbicaciones('inventario'), { forceFresh })
}

/** @returns {Promise<object | null>} active location matching code or name */
export const findUbicacionInSnapshot = async (value) => {
  const norm = String(value).toLowerCase()
  const snapshot = await readSnapshot(ALL_UBICACIONES_KEY)
  return (snapshot?.data ?? []).find(
    (u) => (u.codigo || '').toLowerCase() === norm || (u.nombre || '').toLowerCase() === norm,
  ) ?? null
}

export const getIntegratedInventory = (params) =>
  api.get('/wmshub/integrated-inventory', { params }).then(r => r.data)

// Inventory sessions (batch save — sends all scans at once)
export const saveInventorySession = (body) =>
  api.post('/wmshub/inventory-session', body).then(r => r.data)

export const getInventorySessions = (params) =>
  api.get('/wmshub/inventory-sessions', { params }).then(r => r.data)

// A session's scan list can run into the tens of thousands of rows — give it real headroom
// instead of the default 15s client timeout (the backend query itself has no timeout either,
// see req.tExportTransaction in wms.routes.js).
export const getInventorySession = (id) =>
  api.get(`/wmshub/inventory-session/${id}`, { timeout: 120000 }).then(r => r.data)

// Bulk detail export payload (sessions + all their scans) for the Registros multi-select export
export const getInventorySessionsExportDetail = (ids) =>
  api.post('/wmshub/inventory-sessions/export-detail', { ids }, { timeout: 120000 }).then(r => r.data)

// Import of tarimas captured outside the system. A 5000-row file needs far more
// than the default 15s, both to validate and to write.
const IMPORT_TIMEOUT_MS = 120000

const postImport = (step, payload) =>
  api.post(`/wmshub/inventory-import/${step}`, payload, { timeout: IMPORT_TIMEOUT_MS }).then(r => r.data.data)

export const previewInventoryImport = (payload) => postImport('preview', payload)

export const commitInventoryImport = (payload) => postImport('commit', payload)

export const updateInventorySession = (id, body) =>
  api.patch(`/wmshub/inventory-session/${id}`, body).then(r => r.data)

// Tarimas already registered today at a given ubicacion — drives the "agregar a la
// tarima anterior" prompt instead of silently creating a second tarima for the same spot.
export const getUbicacionActivity = (params) =>
  api.get('/wmshub/inventory-ubicacion-activity', { params }).then(r => r.data)

export const appendInventorySession = (id, body) =>
  api.post(`/wmshub/inventory-session/${id}/append`, body).then(r => r.data)

export const getInventoryCodeSearch = (q) =>
  api.get('/wmshub/inventory-code-search', { params: { q } }).then(r => r.data)

export const deleteInventorySession = (id) =>
  api.delete(`/wmshub/inventory-session/${id}`).then(r => r.data)

export const createInventoryScan = (body) =>
  api.post('/wmshub/inventory-scan', body).then(r => r.data)

export const checkInventoryDuplicates = (body) =>
  api.post('/wmshub/inventory-duplicates/check', body).then(r => r.data)

export const updateInventoryScan = (id, body) =>
  api.put(`/wmshub/inventory-scan/${id}`, body).then(r => r.data)

export const deleteInventoryScan = (id) =>
  api.delete(`/wmshub/inventory-scan/${id}`).then(r => r.data)
