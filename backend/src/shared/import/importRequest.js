import { safeTz } from '../utils/dateUtils.js'
import { MAX_IMPORT_ROWS } from './importCore.js'

/**
 * Entrada de las rutas de importacion: validacion del cuerpo antes de planear.
 * Sin reglas de ningun modulo.
 */

const MAX_FILE_NAME_LENGTH = 255

const isPlainObject = (value) => (
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
)

// Postgres no admite el caracter NUL en columnas de texto.
const hasNul = (text) => text.includes('\u0000')

const isCell = (value) => (
  value === null || (typeof value === 'string' ? !hasNul(value) : Number.isFinite(value))
)

const withinLimit = (key, value, cellLimits) => (
  typeof value !== 'string' || !Object.hasOwn(cellLimits, key) || value.length <= cellLimits[key]
)

const isImportRow = (row, cellLimits) => (
  isPlainObject(row) && Number.isSafeInteger(row.row) && Object.values(row).every(isCell)
  && Object.entries(row).every(([key, value]) => withinLimit(key, value, cellLimits))
)

/**
 * @param {unknown} rows
 * @param {Record<string, number>} [cellLimits] largo maximo por columna de texto
 * @returns {'NO_ROWS' | 'TOO_MANY_ROWS' | 'INVALID_ROWS' | null} null si se puede planear
 */
export function importRowsError(rows, cellLimits = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return 'NO_ROWS'
  if (rows.length > MAX_IMPORT_ROWS) return 'TOO_MANY_ROWS'
  if (!rows.every((row) => isImportRow(row, cellLimits))) return 'INVALID_ROWS'
  const numbers = new Set(rows.map((row) => row.row))
  return numbers.size === rows.length ? null : 'INVALID_ROWS'
}

export function importTimezone(req) {
  return safeTz(req.fullUser?.zona_horaria)
}

export function importFileName(value) {
  if (typeof value !== 'string' || hasNul(value)) return null
  return value.trim().slice(0, MAX_FILE_NAME_LENGTH) || null
}

export function sendImportError(res, status, code) {
  return res.status(status).json({ success: false, error: code, code })
}

const MAX_IMPORT_REQUEST_BYTES = 4 * 1024 * 1024

export function importRequestTooLarge(req) {
  return Number(req.headers?.['content-length']) > MAX_IMPORT_REQUEST_BYTES
    || Buffer.byteLength(JSON.stringify(req.body ?? {})) > MAX_IMPORT_REQUEST_BYTES
}
