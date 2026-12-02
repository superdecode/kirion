import { cellText, parseLocalDateTime, isPlaceholderCode } from '../../../shared/import/importCore.js'
import { normalizeScanCode } from '../../../shared/utils/codeNormalization.js'

/**
 * Lectura de una fila del archivo de Surtido: sin consultas ni reglas de grupo.
 */

export const MAX_BOX_CODE_LENGTH = 100
export const MAX_CANTIDAD = 1_000_000

const POSITIVE_INT_RE = /^\d+$/

/** @returns {{quantity: number, ok: boolean}} vacio es 1; solo enteros positivos */
export function parseCantidad(value) {
  const text = cellText(value)
  if (text === '') return { quantity: 1, ok: true }
  const quantity = POSITIVE_INT_RE.test(text) ? Number(text) : NaN
  return Number.isSafeInteger(quantity) && quantity > 0 && quantity <= MAX_CANTIDAD
    ? { quantity, ok: true }
    : { quantity: 1, ok: false }
}

const isUsableCode = (rawCode, code) => (
  Boolean(code) && !isPlaceholderCode(rawCode) && code.length <= MAX_BOX_CODE_LENGTH
)

export function parseRow(row, index, ctx) {
  const rawCode = cellText(row.codigo_caja)
  const code = normalizeScanCode(rawCode)
  const { quantity, ok } = parseCantidad(row.cantidad)
  return {
    source: row,
    index,
    orderNo: cellText(row.orden_salida),
    rawCode,
    code,
    codeOk: isUsableCode(rawCode, code),
    quantity,
    quantityOk: ok,
    scannedAt: parseLocalDateTime(row.fecha_hora, ctx.tz),
    operator: ctx.operators.get(cellText(row.operador).toLowerCase()) || null,
    ubicacion: cellText(row.ubicacion) || null,
    notes: cellText(row.notas) || null,
    tarimaRef: cellText(row.tarima_ref) || null,
  }
}
