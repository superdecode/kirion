import { EXAMPLE_REFERENCE } from '../../../core/import/parseSheet'
import { INVENTORY_CELL_LIMITS } from './inventoryImportLimits'
import { findCodeInInventory } from '../../Shared/Wms/findCodeInInventory'
import { classifyItem, resolveSwap } from '../utils/classify'
import { buildBoxStockMap } from '../utils/boxStockMap'
import { commitInventoryImport, getBoxStock, previewInventoryImport } from '../services/inventarioService'

const ESTADO_BY_STATUS = { ok: 'ok', blocked: 'bloqueado', nowms: 'no_wms' }

const column = (key, required, example) => ({
  key, required, example, helpKey: `import.inventario.help.${key}`,
  ...(INVENTORY_CELL_LIMITS[key] ? { maxLength: INVENTORY_CELL_LIMITS[key] } : {}),
})

const COLUMNS = [
  column('referencia', false, EXAMPLE_REFERENCE),
  column('fecha_hora', true, '2026-12-01 09:30'),
  column('operador', true, 'operador@empresa.com'),
  column('tipo', true, 'unificado'),
  column('ubicacion_origen', true, 'A-01-01'),
  column('codigo', true, '62503559-3'),
  column('codigo_2', false, ''),
  column('estado', false, 'ok'),
  column('ubicacion_destino', false, ''),
  column('notas', false, ''),
]

const stockError = (cause) => Object.assign(new Error('STOCK_UNAVAILABLE'), {
  code: 'STOCK_UNAVAILABLE', cause,
})

// Solo stock recien descargado: una copia vieja o incompleta daria no_wms falsos.
async function loadFreshStockMap() {
  let response
  try {
    response = await getBoxStock({ forceFresh: true })
  } catch (err) {
    throw stockError(err)
  }
  if (response?.data?.partial) throw stockError()
  const map = buildBoxStockMap(response?.data?.records ?? [])
  if (map.size === 0) throw stockError()
  return map
}

// Los mismos textos que el servidor rechaza como codigo: no deben moverse de columna.
const PLACEHOLDER_CODES = new Set([
  '#N/A', '#REF!', '#VALUE!', '#DIV/0!', '#NAME?', '#NUM!', '#NULL!',
  'N/A', 'NA', 'NULL', 'NONE', '-', '0',
])

const hasText = (value) => Boolean(String(value ?? '').trim())

const isPlaceholder = (value) => PLACEHOLDER_CODES.has(String(value ?? '').trim().toUpperCase())

const findItem = (code, stockMap) => findCodeInInventory(code, stockMap).item

// La captura muestra '-' cuando no hay dato y no lo guarda.
const captureText = (value) => {
  const text = String(value ?? '').trim()
  return text === '-' ? '' : text
}

// Mismos limites que el servidor: un texto largo del stock no debe rechazar el envio.
const MAX_SKU = 200
const MAX_PRODUCT_NAME = 500
const MAX_CELL_NO = 100

const capped = (value, max) => captureText(value).slice(0, max)

// Datos que la captura en vivo guarda con cada caja.
const captureFields = ({ sku, product, location }, wasSwapped = false) => ({
  sku: capped(sku, MAX_SKU),
  product_name: capped(product, MAX_PRODUCT_NAME),
  cell_no: capped(location, MAX_CELL_NO),
  was_swapped: wasSwapped ? '1' : '',
})

const itemFields = (item) => captureFields({
  sku: item?.customizeCode, product: item?.productName, location: item?.cellNo,
})

const estadoFor = (row, status) => (hasText(row.estado) ? row.estado : ESTADO_BY_STATUS[status])

// Como en la captura: si solo codigo_2 esta en stock, pasa a ser el codigo principal.
function resolveEmptyEstado(row, item, stockMap) {
  const { codigo, codigo_2: codigo2 } = row
  if (item || !codigo2 || isPlaceholder(codigo)) {
    return { ...row, estado: estadoFor(row, classifyItem(item).status), ...itemFields(item) }
  }
  const swap = resolveSwap(
    { raw: codigo, code: codigo }, { code: codigo2, item: findItem(codigo2, stockMap) }, codigo2,
  )
  const codes = swap.wasSwapped ? { codigo: codigo2, codigo_2: codigo } : {}
  return {
    ...row, ...codes, estado: ESTADO_BY_STATUS[swap.status], ...captureFields(swap, swap.wasSwapped),
  }
}

// Con estado escrito en el archivo se respeta y nunca se intercambian los codigos.
function resolveFromStock(row, stockMap) {
  const item = isPlaceholder(row.codigo) ? null : findItem(row.codigo, stockMap)
  if (hasText(row.estado)) return { ...row, ...itemFields(item) }
  return resolveEmptyEstado(row, item, stockMap)
}

const needsStock = (row) => hasText(row.codigo) && !hasText(row.estado)

// Con todos los estados escritos el stock solo aporta datos de apoyo: sin el, se envian las filas tal cual.
async function loadOptionalStockMap() {
  try {
    return await loadFreshStockMap()
  } catch {
    return null
  }
}

/**
 * Agrega a cada fila con codigo los datos del stock actual y completa los
 * `estado` vacios; en esas filas puede intercambiar `codigo` y `codigo_2`.
 * Si todos los estados vienen escritos y el stock no carga, devuelve las filas sin esos datos.
 *
 * @param {object[]} rows
 * @returns {Promise<object[]>} filas nuevas; no modifica las recibidas
 * @throws {Error & {code: 'STOCK_UNAVAILABLE'}} solo si algun estado esta vacio
 */
async function prepareRows(rows) {
  if (!rows.some((row) => hasText(row.codigo))) return rows
  const stockMap = rows.some(needsStock) ? await loadFreshStockMap() : await loadOptionalStockMap()
  if (!stockMap) return rows
  return rows.map((row) => (hasText(row.codigo) ? resolveFromStock(row, stockMap) : row))
}

export const inventoryImportDefinition = {
  id: 'inventario',
  templateName: 'plantilla-importacion-inventario.xlsx',
  columns: COLUMNS,
  instructionKeys: ['operador', 'fecha', 'grupos', 'estado'].map((name) => `import.inventario.rule.${name}`),
  // Datos de cabecera que la vista previa muestra por tarima.
  previewColumns: [
    { key: 'operador', labelKey: 'inventario.registros.operator' },
    { key: 'tipo', labelKey: 'inventario.registros.type' },
  ],
  errorKeys: { STOCK_UNAVAILABLE: 'import.inventario.error.STOCK_UNAVAILABLE' },
  getRecordCode: (record) => record.tarima_code,
  // Captures queued offline on this device must reach the server before importing.
  pendingQueueTypes: ['inventario_session'],
  prepareRows,
  preview: previewInventoryImport,
  commit: commitInventoryImport,
}
