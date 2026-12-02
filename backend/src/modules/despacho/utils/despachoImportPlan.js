import {
  cellText, groupRows, mixedHeaderErrors, undatedSiblingErrors, summarize,
} from '../../../shared/import/importCore.js'
import { parseRow, TIPOS } from './despachoImportRows.js'
import { orderConflictCode, existingScanCode, fileDuplicateCodes } from './despachoImportChecks.js'

/**
 * Plan de importacion de Despacho: valida y agrupa filas en folios, sin leer ni escribir
 * la base. Vista previa y confirmacion usan el mismo plan.
 *
 * Duplicados: los del escaneo de Despacho (caja repetida en el folio, caja del mismo dia
 * local de su fecha_hora en otro folio no cancelado, caja ya validada para la orden,
 * orden cancelada u, solo en por_orden, orden en otro folio activo), con el dia tomado de la fila.
 */

const HEADER_KEYS = ['tipo', 'conductor', 'unidad', 'fecha_salida', 'destino']
const BASE_REQUIRED = ['tipo', 'conductor', 'unidad', 'fecha_salida', 'codigo_caja', 'fecha_hora', 'operador']

const requiredFields = (parsed) => [
  ...BASE_REQUIRED,
  ...(parsed.tipo === 'por_destino' ? ['destino'] : []),
  ...(parsed.tipo === 'por_orden' ? ['orden_salida'] : []),
]

function lookupError(matches, prefix) {
  if (matches.length === 0) return `UNKNOWN_${prefix}`
  return matches.length > 1 ? `AMBIGUOUS_${prefix}` : null
}

function dateError(parsed, ctx) {
  if (!parsed.scannedAt) return 'BAD_DATE'
  return parsed.scannedAt.getTime() > ctx.now.getTime() ? 'FUTURE_DATE' : null
}

function boxError(parsed, ctx, fileDuplicates) {
  if (!parsed.codeOk) return 'BAD_CODE'
  if (fileDuplicates.has(parsed)) return fileDuplicates.get(parsed)
  if (!parsed.scannedAt) return null
  return existingScanCode(ctx.existingScans.get(parsed.code) || [], parsed, ctx.tz)
}

function orderError(parsed, ctx, reused) {
  if (!parsed.orderOk) return 'BAD_ORDER'
  return orderConflictCode(ctx.orderConflicts, parsed.orderNo, parsed.tipo) || (reused.has(parsed) ? 'ORDER_IN_ACTIVE_FOLIO' : null)
}

function rowErrors(parsed, ctx, lookups) {
  const missing = new Set(requiredFields(parsed).filter((field) => !cellText(parsed.source[field])))
  const checks = [
    ['tipo', () => (TIPOS.includes(parsed.tipo) ? null : 'BAD_TIPO')],
    ['conductor', () => lookupError(parsed.conductores, 'CONDUCTOR')],
    ['unidad', () => lookupError(parsed.unidades, 'UNIDAD')],
    ['fecha_salida', () => (parsed.salida ? null : 'BAD_DATE')],
    ['fecha_hora', () => dateError(parsed, ctx)],
    ['operador', () => (parsed.operator ? null : 'UNKNOWN_OPERATOR')],
    ['codigo_caja', () => boxError(parsed, ctx, lookups.fileDuplicates)],
    ['orden_salida', () => orderError(parsed, ctx, lookups.reusedOrders)],
  ]
  const invalid = checks
    .filter(([field]) => !missing.has(field))
    .map(([field, check]) => ({ row: parsed.source.row, field, code: check() }))
    .filter((error) => error.code)
  return [...[...missing].map((field) => ({ row: parsed.source.row, field, code: 'REQUIRED' })), ...invalid]
}

// Filas por_orden cuya orden ya aparecio en otro folio (anterior) del mismo archivo.
// Las filas por_destino pueden repartir una orden entre folios, como la captura.
function findReusedOrders(parsedRows, groupOf) {
  const firstGroup = new Map()
  const reused = new Set()
  for (const parsed of parsedRows) {
    if (!parsed.orderNo) continue
    if (!firstGroup.has(parsed.orderNo)) firstGroup.set(parsed.orderNo, groupOf.get(parsed))
    else if (firstGroup.get(parsed.orderNo) !== groupOf.get(parsed) && parsed.tipo !== 'por_destino') reused.add(parsed)
  }
  return reused
}

const byCapture = (a, b) => (a.scannedAt.getTime() - b.scannedAt.getTime()) || (a.source.row - b.source.row)

const toScan = (parsed) => ({
  row: parsed.source.row, code: parsed.code, scannedAt: parsed.scannedAt.toISOString(),
  tarimaRef: parsed.tarimaRef, operatorId: parsed.operator.id,
})

function toOrders(sorted) {
  const orders = []
  for (const parsed of sorted) {
    const found = orders.find((order) => order.orderNo === parsed.orderNo)
    if (found) found.scans.push(toScan(parsed))
    else orders.push({ orderNo: parsed.orderNo, scans: [toScan(parsed)] })
  }
  return orders
}

// Solo para grupos sin errores: la cabecera es la de la primera fila.
function toRecord(parsedRows) {
  const [first] = parsedRows
  const sorted = [...parsedRows].sort(byCapture)
  const [conductor] = first.conductores
  const [unidad] = first.unidades
  return {
    tipo: first.tipo,
    conductorId: conductor.id, conductorName: conductor.name,
    unidadId: unidad.id, unidadName: unidad.name,
    fechaSalida: first.salida.toISOString(),
    destino: first.tipo === 'por_destino' ? first.destino : null,
    operatorId: sorted[0].operator.id, operatorName: sorted[0].operator.name,
    validarPorTarimas: parsedRows.some((parsed) => parsed.tarimaRef !== null),
    boxCount: parsedRows.length,
    orders: toOrders(sorted),
  }
}

function toPlanGroup(group, parsedByRow, ctx, lookups, siblingErrors) {
  const parsedRows = group.rows.map((row) => parsedByRow.get(row))
  const errors = [
    ...parsedRows.flatMap((parsed) => rowErrors(parsed, ctx, lookups)),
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
    record: valid ? toRecord(parsedRows) : null,
  }
}

// Como la captura: se crea un folio mientras el uso del mes este por debajo del limite.
function applyPlanLimit(groups, { limit, used }) {
  if (limit === null || limit === undefined) return groups
  let remaining = limit - used
  return groups.map((group) => {
    if (!group.valid) return group
    if (remaining > 0) {
      remaining -= 1
      return group
    }
    const errors = group.rowNumbers.map((row) => ({ row, field: null, code: 'PLAN_LIMIT_REACHED' }))
    return { ...group, valid: false, errors, record: null }
  })
}

function summarizeFolios(groups) {
  const base = summarize(groups)
  return { records: base.records, groups: base.records, rows: base.rows, rejectedRows: base.rejectedRows }
}

/**
 * @param {object[]} rows filas del archivo, en su orden
 * @param {{tz: string, now: Date,
 *   operators: Map<string, {id: unknown, name: string}>,
 *   conductores: Map<string, {id: unknown, name: string}[]>,
 *   unidades: Map<string, {id: unknown, name: string}[]>,
 *   orderConflicts: Map<string, 'cancelled' | 'folio'>,
 *   existingScans: Map<string, {validatedAt: string | Date, orderNo: string | null}[]>,
 *   planUsage: {limit: number | null, used: number}}} ctx
 * @returns {{groups: object[], summary: {records: number, groups: number, rows: number, rejectedRows: number}}}
 *   records son folios a crear.
 */
export function buildDespachoImportPlan(rows, ctx) {
  const parsedList = rows.map((row, index) => parseRow(row, index, ctx))
  const parsedByRow = new Map(rows.map((row, index) => [row, parsedList[index]]))
  const grouped = groupRows(rows, HEADER_KEYS)
  const groupOf = new Map(grouped.flatMap((group) => group.rows.map((row) => [parsedByRow.get(row), group.key])))
  const lookups = {
    fileDuplicates: fileDuplicateCodes(parsedList, groupOf, ctx.tz),
    reusedOrders: findReusedOrders(parsedList, groupOf),
  }
  const undated = undatedSiblingErrors(grouped, HEADER_KEYS, ctx.tz)
  const groups = applyPlanLimit(
    grouped.map((group) => toPlanGroup(group, parsedByRow, ctx, lookups, undated.get(group.key) || [])),
    ctx.planUsage || { limit: null, used: 0 }
  )
  return { groups, summary: summarizeFolios(groups) }
}

