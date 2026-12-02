import { cellText, parseLocalDateTime, isPlaceholderCode } from '../../../shared/import/importCore.js'
import { normalizeScanCode } from '../../../shared/utils/codeNormalization.js'
import { UNASSIGNED_ORDER_NO } from './folioOrders.js'

/**
 * Lectura de una fila del archivo de Despacho: sin consultas ni reglas de grupo.
 */

export const MAX_BOX_CODE_LENGTH = 100
export const TIPOS = ['por_orden', 'por_destino']

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export const lower = (value) => cellText(value).toLowerCase()

/**
 * fecha_salida: `AAAA-MM-DD` (00:00 UTC, como la captura al enviar solo la fecha a una
 * columna timestamptz con la sesion en UTC) o `AAAA-MM-DD HH:MM` en la zona del importador.
 *
 * @returns {Date | null}
 */
export function parseSalida(value, tz) {
  const text = cellText(value)
  const match = text.match(DATE_ONLY_RE)
  if (!match) return parseLocalDateTime(text, tz)
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  const intact = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  return intact ? date : null
}

const isUsableCode = (rawCode, code) => (
  Boolean(code) && !isPlaceholderCode(rawCode) && code.length <= MAX_BOX_CODE_LENGTH
)

export function parseRow(row, index, ctx) {
  const rawCode = cellText(row.codigo_caja)
  const code = normalizeScanCode(rawCode)
  const orderNo = cellText(row.orden_salida) || null
  return {
    source: row,
    index,
    tipo: lower(row.tipo),
    orderNo,
    code,
    codeOk: isUsableCode(rawCode, code),
    orderOk: orderNo === null || orderNo.toUpperCase() !== UNASSIGNED_ORDER_NO,
    scannedAt: parseLocalDateTime(row.fecha_hora, ctx.tz),
    salida: parseSalida(row.fecha_salida, ctx.tz),
    operator: ctx.operators.get(lower(row.operador)) || null,
    conductores: ctx.conductores.get(lower(row.conductor)) || [],
    unidades: ctx.unidades.get(lower(row.unidad)) || [],
    destino: cellText(row.destino) || null,
    tarimaRef: cellText(row.tarima_ref) || null,
  }
}
