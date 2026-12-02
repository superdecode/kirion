import {
  cellText, parseLocalDateTime, groupRows, mixedHeaderErrors, undatedSiblingErrors, summarize,
  isPlaceholderCode,
} from '../../../shared/import/importCore.js'
import { normalizeScanCode } from '../../../shared/utils/codeNormalization.js'
import { dayCodeKey, secondaryCodes } from './inventoryImportData.js'

/**
 * Plan de importacion de Inventario: valida y agrupa filas, sin leer ni escribir
 * la base. Vista previa y confirmacion usan el mismo plan.
 */

const HEADER_KEYS = ['operador', 'tipo', 'ubicacion_origen', 'ubicacion_destino']
const REQUIRED_FIELDS = ['fecha_hora', 'operador', 'tipo', 'ubicacion_origen', 'codigo', 'estado']
const SCAN_TYPES = new Set(['unificado', 'clasificacion'])
const SCAN_STATUS_BY_ESTADO = new Map([['ok', 'ok'], ['bloqueado', 'blocked'], ['no_wms', 'nowms']])
// Datos del stock que envia el navegador, como en la captura; no son columnas del archivo.
const CAPTURE_TEXT_LIMITS = { sku: 200, product_name: 500, cell_no: 100 }

const lower = (value) => cellText(value).toLowerCase()

function parseRow(row, ctx) {
  const code = cellText(row.codigo)
  return {
    source: row,
    code,
    normalizedCode: normalizeScanCode(code),
    scannedAt: parseLocalDateTime(row.fecha_hora, ctx.tz),
    // Texto ya validado como hora local cuando scannedAt existe.
    day: cellText(row.fecha_hora).slice(0, 10),
    operator: ctx.operators.get(lower(row.operador)) || null,
    scanType: lower(row.tipo),
    scanStatus: SCAN_STATUS_BY_ESTADO.get(lower(row.estado)) || null,
    destination: lower(row.ubicacion_destino),
  }
}

function codeKeys(parsed) {
  const keys = (codes) => codes.filter(Boolean).map((code) => dayCodeKey(parsed.day, code))
  return {
    codigo: keys([parsed.normalizedCode]),
    codigo_2: keys(secondaryCodes(parsed.source.codigo_2)),
  }
}

/** @returns {Map<object, Set<string>>} columnas repetidas el mismo dia en filas anteriores */
function findDuplicates(parsedRows) {
  const seen = new Set()
  const duplicates = new Map()
  for (const parsed of parsedRows) {
    if (!parsed.scannedAt) continue
    const entries = Object.entries(codeKeys(parsed))
    const repeated = entries.filter(([, keys]) => keys.some((key) => seen.has(key))).map(([field]) => field)
    duplicates.set(parsed, new Set(repeated))
    // Se agregan al final: una fila no se repite contra si misma.
    entries.flatMap(([, keys]) => keys).forEach((key) => seen.add(key))
  }
  return duplicates
}

function dateError(parsed, ctx) {
  if (!parsed.scannedAt) return 'BAD_DATE'
  return parsed.scannedAt.getTime() > ctx.now.getTime() ? 'FUTURE_DATE' : null
}

function repeatedError(field, parsed, ctx, duplicates) {
  if (duplicates.get(parsed)?.has(field)) return 'DUPLICATE_IN_FILE'
  const registered = parsed.scannedAt && codeKeys(parsed)[field].some((key) => ctx.existingCodes.has(key))
  return registered ? 'ALREADY_REGISTERED' : null
}

function codeError(parsed, ctx, duplicates) {
  if (!parsed.normalizedCode || isPlaceholderCode(parsed.source.codigo)) return 'BAD_CODE'
  return repeatedError('codigo', parsed, ctx, duplicates)
}

function secondaryCodeError(parsed, ctx, duplicates) {
  if (isPlaceholderCode(parsed.source.codigo_2)) return 'BAD_CODE'
  return repeatedError('codigo_2', parsed, ctx, duplicates)
}

function rowErrors(parsed, ctx, duplicates) {
  const { source } = parsed
  const missing = new Set(REQUIRED_FIELDS.filter((field) => !cellText(source[field])))
  const checks = [
    ['fecha_hora', () => dateError(parsed, ctx)],
    ['operador', () => (parsed.operator ? null : 'UNKNOWN_OPERATOR')],
    ['tipo', () => (SCAN_TYPES.has(parsed.scanType) ? null : 'BAD_TYPE')],
    ['codigo', () => codeError(parsed, ctx, duplicates)],
    ['codigo_2', () => secondaryCodeError(parsed, ctx, duplicates)],
    ['estado', () => (parsed.scanStatus ? null : 'BAD_STATUS')],
    ['ubicacion_destino', () => (
      !parsed.destination || ctx.ubicaciones.has(parsed.destination) ? null : 'UNKNOWN_UBICACION'
    )],
  ]
  const invalid = checks
    .filter(([field]) => !missing.has(field))
    .map(([field, check]) => ({ row: source.row, field, code: check() }))
    .filter((error) => error.code)
  return [
    ...[...missing].map((field) => ({ row: source.row, field, code: 'REQUIRED' })),
    ...invalid,
  ]
}

function captureFields(source) {
  const texts = Object.entries(CAPTURE_TEXT_LIMITS)
    .map(([key, limit]) => [key, cellText(source[key]).slice(0, limit) || null])
  return { ...Object.fromEntries(texts), was_swapped: cellText(source.was_swapped) === '1' }
}

function toScan(parsed) {
  return {
    scanned_code: parsed.code,
    normalized_code: parsed.normalizedCode,
    code2: cellText(parsed.source.codigo_2) || null,
    scan_status: parsed.scanStatus,
    scanned_at: parsed.scannedAt.toISOString(),
    ...captureFields(parsed.source),
  }
}

// Solo para grupos sin errores: la cabecera es la de la primera fila.
function toRecord(parsedRows, ctx) {
  const [first] = parsedRows
  const notes = [...new Set(parsedRows.map((p) => cellText(p.source.notas)).filter(Boolean))]
  return {
    scanType: first.scanType,
    operatorId: first.operator.id,
    originLocation: cellText(first.source.ubicacion_origen),
    ubicacionId: first.destination ? ctx.ubicaciones.get(first.destination).id : null,
    notes: notes.join('; ') || null,
    scans: parsedRows.map(toScan),
  }
}

function toPlanGroup(group, parsedByRow, ctx, duplicates, siblingErrors) {
  const parsedRows = group.rows.map((row) => parsedByRow.get(row))
  const errors = [
    ...parsedRows.flatMap((parsed) => rowErrors(parsed, ctx, duplicates)),
    ...mixedHeaderErrors(group.rows, HEADER_KEYS),
    ...siblingErrors,
  ]
  const valid = errors.length === 0
  return {
    key: group.key,
    reference: group.reference,
    rowNumbers: group.rows.map((row) => row.row),
    valid,
    errors,
    record: valid ? toRecord(parsedRows, ctx) : null,
  }
}

/**
 * @param {object[]} rows filas del archivo, en su orden
 * @param {{tz: string, now: Date, operators: Map<string, {id: unknown}>,
 *   ubicaciones: Map<string, {id: unknown}>, existingCodes: Set<string>}} ctx
 * @returns {{groups: object[], summary: {records: number, rows: number, rejectedRows: number}}}
 */
export function buildInventoryImportPlan(rows, ctx) {
  const parsedByRow = new Map(rows.map((row) => [row, parseRow(row, ctx)]))
  const duplicates = findDuplicates([...parsedByRow.values()])
  const grouped = groupRows(rows, HEADER_KEYS)
  const undated = undatedSiblingErrors(grouped, HEADER_KEYS, ctx.tz)
  const groups = grouped.map((group) => (
    toPlanGroup(group, parsedByRow, ctx, duplicates, undated.get(group.key) || [])
  ))
  return { groups, summary: summarize(groups) }
}
