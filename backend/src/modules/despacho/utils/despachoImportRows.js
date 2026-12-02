import { cellText, parseLocalDateTime, isPlaceholderCode } from '../../../shared/import/importCore.js'
import { normalizeScanCode } from '../../../shared/utils/codeNormalization.js'
import { UNASSIGNED_ORDER_NO } from './folioOrders.js'

/**
 * Lectura de una fila del archivo de Despacho: sin consultas ni reglas de grupo.
 */

export const MAX_BOX_CODE_LENGTH = 100
export const TIPOS = ['por_orden', 'por_destino']

const SALIDA_RE = /^(\d{4})-(\d{2})-(\d{2})(?: (?:[01]\d|2[0-3]):[0-5]\d)?$/

export const lower = (value) => cellText(value).toLowerCase()

/**
 * fecha_salida: `AAAA-MM-DD`, con o sin hora (`AAAA-MM-DD HH:MM`, como llega una fecha
 * de Excel). Siempre se guarda el dia como 00:00 UTC, que es lo que escribe la captura
 * (envia solo la fecha a una columna timestamptz con la sesion en UTC); la hora, si
 * viene, se valida pero no mueve el dia, sea cual sea la zona del importador.
 *
 * @returns {Date | null}
 */
export function parseSalida(value) {
  const text = cellText(value)
  const match = text.match(SALIDA_RE)
  if (!match) return null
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
    salida: parseSalida(row.fecha_salida),
    operator: ctx.operators.get(lower(row.operador)) || null,
    conductores: ctx.conductores.get(lower(row.conductor)) || [],
    unidades: ctx.unidades.get(lower(row.unidad)) || [],
    destino: cellText(row.destino) || null,
    tarimaRef: cellText(row.tarima_ref) || null,
  }
}
