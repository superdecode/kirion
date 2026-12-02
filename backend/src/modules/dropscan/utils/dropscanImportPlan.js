import {
  cellText, parseLocalDateTime, groupRows, mixedHeaderErrors, undatedSiblingErrors, summarize,
  isPlaceholderCode,
} from '../../../shared/import/importCore.js'
import { parsePeso } from './peso.js'

/**
 * Plan de importacion de DropScan: valida y agrupa filas en tarimas, sin leer ni
 * escribir la base. Vista previa y confirmacion usan el mismo plan.
 *
 * Regla de duplicados propia de DropScan (la misma que la captura): una guia no
 * puede estar en dos tarimas, sin limite de dia.
 */

export const MAX_GUIA_CODE_LENGTH = 100
const HEADER_KEYS = ['empresa', 'canal', 'operador']
const REQUIRED_FIELDS = ['empresa', 'canal', 'fecha_hora', 'operador', 'codigo_guia']
const WEIGHT_TEXT_RE = /^\d+(\.\d+)?$/

const lower = (value) => cellText(value).toLowerCase()

// Igual que la captura: recortada y en mayusculas.
export const guiaCode = (value) => cellText(value).toUpperCase()

// Vacio es valido (peso opcional); texto con letras o signo no.
function parseWeight(value) {
  const text = cellText(value).replace(',', '.')
  if (!text) return { weight: null, ok: true }
  if (typeof value !== 'number' && !WEIGHT_TEXT_RE.test(text)) return { weight: null, ok: false }
  const weight = parsePeso(Number(text))
  return { weight, ok: weight !== null }
}

function parseRow(row, ctx) {
  const { weight, ok: weightOk } = parseWeight(row.peso_kg)
  return {
    source: row,
    code: guiaCode(row.codigo_guia),
    scannedAt: parseLocalDateTime(row.fecha_hora, ctx.tz),
    operator: ctx.operators.get(lower(row.operador)) || null,
    empresas: ctx.empresas.get(lower(row.empresa)) || [],
    canales: ctx.canales.get(lower(row.canal)) || [],
    weight,
    weightOk,
  }
}

const isUsableCode = (parsed) => (
  Boolean(parsed.code) && !isPlaceholderCode(parsed.source.codigo_guia) && parsed.code.length <= MAX_GUIA_CODE_LENGTH
)

/** @returns {Set<object>} filas cuyo codigo ya aparecio en una fila anterior del archivo */
function findRepeated(parsedRows) {
  const seen = new Set()
  const repeated = new Set()
  for (const parsed of parsedRows) {
    if (!isUsableCode(parsed)) continue
    if (seen.has(parsed.code)) repeated.add(parsed)
    seen.add(parsed.code)
  }
  return repeated
}

function dateError(parsed, ctx) {
  if (!parsed.scannedAt) return 'BAD_DATE'
  return parsed.scannedAt.getTime() > ctx.now.getTime() ? 'FUTURE_DATE' : null
}

function lookupError(matches, prefix) {
  if (matches.length === 0) return `UNKNOWN_${prefix}`
  return matches.length > 1 ? `AMBIGUOUS_${prefix}` : null
}

function codeError(parsed, ctx, repeated) {
  if (!isUsableCode(parsed)) return 'BAD_CODE'
  if (repeated.has(parsed)) return 'DUPLICATE_IN_FILE'
  return ctx.existingCodes.has(parsed.code) ? 'ALREADY_REGISTERED' : null
}

function rowErrors(parsed, ctx, repeated) {
  const missing = new Set(REQUIRED_FIELDS.filter((field) => !cellText(parsed.source[field])))
  const checks = [
    ['empresa', () => lookupError(parsed.empresas, 'EMPRESA')],
    ['canal', () => lookupError(parsed.canales, 'CANAL')],
    ['fecha_hora', () => dateError(parsed, ctx)],
    ['operador', () => (parsed.operator ? null : 'UNKNOWN_OPERATOR')],
    ['codigo_guia', () => codeError(parsed, ctx, repeated)],
    ['peso_kg', () => (parsed.weightOk ? null : 'BAD_WEIGHT')],
  ]
  const invalid = checks
    .filter(([field]) => !missing.has(field))
    .map(([field, check]) => ({ row: parsed.source.row, field, code: check() }))
    .filter((error) => error.code)
  return [...[...missing].map((field) => ({ row: parsed.source.row, field, code: 'REQUIRED' })), ...invalid]
}

const toGuia = (parsed) => ({
  row: parsed.source.row, code: parsed.code, scannedAt: parsed.scannedAt.toISOString(), peso: parsed.weight,
})

// Orden de captura: por fecha y, a igual fecha, por fila del archivo.
const byCapture = (a, b) => (a.scannedAt.getTime() - b.scannedAt.getTime()) || (a.source.row - b.source.row)

function chunk(items, size) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
}

// Solo para grupos sin errores: la cabecera es la de la primera fila.
function toRecord(parsedRows, ctx) {
  const [first] = parsedRows
  const [empresa] = first.empresas
  const [canal] = first.canales
  const guias = [...parsedRows].sort(byCapture).map(toGuia)
  return {
    empresaId: empresa.id, empresaName: empresa.name,
    canalId: canal.id, canalName: canal.name,
    operatorId: first.operator.id, operatorName: first.operator.name,
    tarimas: chunk(guias, ctx.guiasPerTarima).map((part) => ({ guias: part })),
  }
}

function toPlanGroup(group, parsedByRow, ctx, repeated, siblingErrors) {
  const parsedRows = group.rows.map((row) => parsedByRow.get(row))
  const errors = [
    ...parsedRows.flatMap((parsed) => rowErrors(parsed, ctx, repeated)),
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

function summarizeTarimas(groups) {
  const base = summarize(groups)
  const valid = groups.filter((group) => group.valid)
  return {
    records: valid.reduce((total, group) => total + group.record.tarimas.length, 0),
    groups: valid.length,
    rows: base.rows,
    rejectedRows: base.rejectedRows,
  }
}

/**
 * @param {object[]} rows filas del archivo, en su orden
 * @param {{tz: string, now: Date, guiasPerTarima: number,
 *   operators: Map<string, {id: unknown, name: string}>,
 *   empresas: Map<string, {id: unknown, name: string}[]>,
 *   canales: Map<string, {id: unknown, name: string}[]>,
 *   existingCodes: Set<string>}} ctx existingCodes en mayusculas
 * @returns {{groups: object[], summary: {records: number, groups: number, rows: number, rejectedRows: number}}}
 *   records son tarimas a crear.
 */
export function buildDropscanImportPlan(rows, ctx) {
  const parsedByRow = new Map(rows.map((row) => [row, parseRow(row, ctx)]))
  const repeated = findRepeated([...parsedByRow.values()])
  const grouped = groupRows(rows, HEADER_KEYS)
  const undated = undatedSiblingErrors(grouped, HEADER_KEYS, ctx.tz)
  const groups = grouped.map((group) => (
    toPlanGroup(group, parsedByRow, ctx, repeated, undated.get(group.key) || [])
  ))
  return { groups, summary: summarizeTarimas(groups) }
}
