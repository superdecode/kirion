/**
 * Pure helpers for Despacho folios created while offline. A temp folio lives
 * under an `offline-f-<ts>` id until the queued create reaches the server; its
 * queued scans then get the real folio id.
 */

export const OFFLINE_FOLIO_PREFIX = 'offline-f-'

export const FOLIO_SCAN_TYPES = ['despacho_order_scan', 'despacho_folio_scan']

/** @param {unknown} id */
export function isOfflineFolioId(id) {
  return typeof id === 'string' && id.startsWith(OFFLINE_FOLIO_PREFIX)
}

const findName = (list, id, field) => {
  if (!Array.isArray(list) || id == null || id === '') return null
  const hit = list.find((row) => String(row?.id) === String(id))
  return hit ? hit[field] ?? null : null
}

/**
 * Builds the temp folio in the same shape getFolio returns ({ folio, orders }),
 * so the validation screens render it from the snapshot unchanged.
 * @param {object} body createFolio body
 * @param {{ now?: number, conductores?: object[], unidades?: object[] }} [opts]
 */
export function buildOfflineFolio(body, opts = {}) {
  const now = opts.now ?? Date.now()
  const id = `${OFFLINE_FOLIO_PREFIX}${now}`
  const createdAt = new Date(now).toISOString()
  const { orders: rawOrders, ...fields } = body || {}
  const bodyOrders = Array.isArray(rawOrders) ? rawOrders : []
  const orders = bodyOrders.map((order, i) => ({
    ...order,
    id: `offline-o-${now}-${i}`,
    folio_id: id,
    bultos: Number.isFinite(Number(order?.bultos)) ? Number(order.bultos) : 0,
    created_at: createdAt,
    scans: [],
  }))
  const folio = {
    ...fields,
    id,
    tipo: body?.tipo ?? 'por_orden',
    folio_numero: `OFF-${now}`,
    estado: 'borrador',
    validar_etiquetado: body?.validar_etiquetado !== false,
    conductor_nombre: findName(opts.conductores, body?.conductor_id, 'nombre'),
    unidad_placa: findName(opts.unidades, body?.unidad_id, 'placa'),
    total_ordenes: orders.length,
    created_at: createdAt,
    offline: true,
  }
  return { folio, orders, orders_added: orders.length }
}

/**
 * Rewrites the folio id of queued Despacho scans that still carry the temp id.
 * Returns a new array; untouched items keep their identity.
 */
export function remapFolioQueueItems(queue, tempFolioId, folioId) {
  return queue.map((item) => {
    if (!FOLIO_SCAN_TYPES.includes(item.type)) return item
    if (item.payload?.folioId !== tempFolioId) return item
    return { ...item, payload: { ...item.payload, folioId } }
  })
}

/**
 * Resolves the folio id of a module queue item through the persisted
 * temp -> real map. Returns the same item when nothing changes.
 */
export function resolveFolioItem(item, remaps) {
  if (!FOLIO_SCAN_TYPES.includes(item?.type)) return item
  const hit = remaps?.[item.payload?.folioId]
  if (!hit) return item
  return { ...item, payload: { ...item.payload, folioId: hit.folioId } }
}

/** Replaces a temp folio in the Validar tabs with the real folio. */
export function applyFolioRemap(tabs, { tempFolioId, folioId, folio_numero }) {
  let changed = false
  const next = tabs.map((tab) => {
    if (tab.folioId !== tempFolioId) return tab
    changed = true
    return { ...tab, folioId, label: folio_numero || tab.label }
  })
  return changed ? next : tabs
}

/** Applies every known remap to the tabs (used when Validar mounts). */
export function applyFolioRemaps(tabs, remaps) {
  return Object.entries(remaps || {}).reduce(
    (acc, [tempFolioId, hit]) => applyFolioRemap(acc, { tempFolioId, ...hit }),
    tabs,
  )
}

const sameId = (a, b) => a != null && b != null && String(a) === String(b)

/** Not-yet-synced por_destino scans of a folio, as ValidarPorDestino keeps them. */
export function pendingFolioScansFromQueue(moduleQueue, folioId) {
  return (moduleQueue || [])
    .filter((i) => i.type === 'despacho_folio_scan' && sameId(i.payload?.folioId, folioId) && !i.payload?.body?.es_sku)
    .map((i) => ({ code: i.payload.body?.codigo_caja, matchedOrderNo: i.payload.body?.matched_order_no ?? null }))
}

/** Not-yet-synced por_orden scans of one order (SKU records included), as ValidarPorOrden keeps them. */
export function pendingOrderScansFromQueue(moduleQueue, folioId, orderId) {
  return (moduleQueue || [])
    .filter((i) => i.type === 'despacho_order_scan'
      && sameId(i.payload?.folioId, folioId)
      && sameId(i.payload?.orderId, orderId))
    .map((i) => i.payload.codigo_caja)
}

/**
 * Boxes queued offline per order id for a por_orden folio (SKU records are not boxes).
 * Read from the live queue, not from component state: the queue shrinks as it syncs,
 * so these counts never double up with the server's own scan rows.
 * @returns {Record<string, number>}
 */
export function queuedOrderBoxCounts(moduleQueue, folioId) {
  const counts = {}
  for (const item of moduleQueue || []) {
    if (item.type !== 'despacho_order_scan' || !sameId(item.payload?.folioId, folioId)) continue
    if (item.payload?.es_sku) continue
    const orderId = String(item.payload?.orderId)
    counts[orderId] = (counts[orderId] || 0) + 1
  }
  return counts
}

/**
 * Boxes queued offline per order number for a por_destino folio.
 * @returns {Record<string, number>}
 */
export function queuedDestinoBoxCounts(moduleQueue, folioId) {
  const counts = {}
  for (const { matchedOrderNo } of pendingFolioScansFromQueue(moduleQueue, folioId)) {
    if (!matchedOrderNo) continue
    counts[matchedOrderNo] = (counts[matchedOrderNo] || 0) + 1
  }
  return counts
}

/**
 * Wraps a server-only action: while the folio id is a temp id it calls
 * `onBlocked` instead and never runs the action.
 */
export function guardServerAction(folioId, fn, onBlocked) {
  return (...args) => {
    if (isOfflineFolioId(folioId)) {
      onBlocked()
      return undefined
    }
    return fn(...args)
  }
}

/** True when the queued create of this temp folio was rejected by the server. */
export function isRejectedFolio(store, id) {
  return Boolean(id != null && store?.rejectedFolios?.[id])
}

/** Message for a blocked rejected-folio tab: names the existing folio when known. */
export function rejectedFolioInfo(store, id) {
  if (!isRejectedFolio(store, id)) return null
  return { reason: store.rejectedFolios[id], existingFolioNumero: store.rejectedFolioNumeros?.[id] ?? null }
}
