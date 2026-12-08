import { generateCodeVariations, normalizeCodeFast } from '../../Shared/Wms/normalizeCode'

/**
 * Indice de stock por codigo, comun a la captura y a la importacion.
 *
 * @param {object[]} records filas de stock por caja
 * @returns {Map<string, object>} variante de codigo a registro con isAvailable e isBlocked
 */
export function buildBoxStockMap(records) {
  // El mapa es local: se llena aqui para no copiarlo por cada codigo.
  const map = new Map()
  for (const item of records) {
    const barcode = normalizeCodeFast(item.customizeBarcode || '')
    const sku     = normalizeCodeFast(item.customizeCode || '')
    // Index by both barcode and SKU — use whichever is available.
    // normalize=false: these codes are already clean from Google Sheets,
    // do NOT run scanner-specific transforms on them.
    const codes = [...new Set([barcode, sku].filter(Boolean))]
    if (codes.length === 0) continue
    const isAvailable = (item.availableAmount ?? 0) > 0
    const isBlocked = (item.lockAmount ?? 0) > 0 && !isAvailable
    const enrichedItem = { ...item, isAvailable, isBlocked }
    for (const code of codes) {
      for (const variant of generateCodeVariations(code, false)) {
        if (!map.has(variant)) map.set(variant, enrichedItem)
      }
    }
  }
  return map
}

/**
 * True when the stock index can classify scans. A Map is not JSON-serializable, so
 * after a reload the persisted store holds `{}` until the stock is loaded again;
 * classifying against that would mark every code as NO WMS.
 *
 * @param {unknown} snapshot
 * @returns {boolean}
 */
export function isStockIndexReady(snapshot) {
  return snapshot instanceof Map && snapshot.size > 0
}
