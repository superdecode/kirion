import { cellText, isPlaceholderCode, parseLocalDateTime } from '../../../shared/import/importCore.js'
import { generateCodeVariations } from '../../../shared/utils/codeNormalization.js'

export const REQUIRED_FIELDS = ['codigo_caja', 'fecha_hora', 'operador', 'ubicacion']
export const RECEPCION_CELL_LIMITS = Object.freeze(Object.fromEntries(
  ['referencia', 'orden_existente', ...REQUIRED_FIELDS, 'cliente'].map((field) => [field, 255])
))

export const lookupKey = (value) => cellText(value).toLowerCase()
export const hasValidationMode = (mode) => mode === 'ubicacion' || mode === 'tarimas'

export function parseRecepcionImportRow(row, tz) {
  const rawCode = cellText(row.codigo_caja)
  const variants = isPlaceholderCode(rawCode) ? [] : generateCodeVariations(rawCode)
  const scannedAt = parseLocalDateTime(row.fecha_hora, tz)
  return {
    source: row,
    orderKey: lookupKey(row.orden_existente),
    email: lookupKey(row.operador),
    code: variants[0] ?? null,
    variants,
    scannedAt,
    day: scannedAt ? cellText(row.fecha_hora).slice(0, 10) : null,
  }
}
