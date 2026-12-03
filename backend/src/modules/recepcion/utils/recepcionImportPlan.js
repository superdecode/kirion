import { cellText, groupRows } from '../../../shared/import/importCore.js'
import { importRowsError } from '../../../shared/import/importRequest.js'
import { recepcionImportMonth } from './recepcionImportData.js'
import {
  hasValidationMode, parseRecepcionImportRow, RECEPCION_CELL_LIMITS, REQUIRED_FIELDS,
} from './recepcionImportRows.js'

function findOrder(orderKey, orders) {
  const matches = orders.get(orderKey) ?? []
  if (matches.length === 0) return { error: 'UNKNOWN_ORDER' }
  if (matches.length > 1) return { error: 'AMBIGUOUS_ORDER' }
  const [order] = matches
  if (order.estado === 'cancelado') return { error: 'ORDER_CANCELLED', order }
  if (!hasValidationMode(order.mode)) return { error: 'ORDER_VALIDATION_MODE_REQUIRED', order }
  return { order }
}

function duplicateCode(row, seenByDay, existingScans) {
  if (!row.day || !row.code) return null
  if (!seenByDay.has(row.day)) seenByDay.set(row.day, new Set())
  const seen = seenByDay.get(row.day)
  const repeated = row.variants.some((code) => seen.has(code))
  for (const code of row.variants) seen.add(code)
  if (repeated) return 'DUPLICATE_IN_FILE'
  return row.variants.some((code) => existingScans.get(code)?.has(row.day)) ? 'DUPLICATE_EXISTING' : null
}

function checkRow(row, ctx, duplicate) {
  const { source, code, scannedAt, email } = row
  const operator = ctx.operators.get(email)
  const dateError = scannedAt ? (scannedAt > ctx.now ? 'FUTURE_DATE' : null) : 'BAD_DATE'
  const checks = {
    codigo_caja: code ? duplicate : 'BAD_CODE',
    fecha_hora: dateError,
    operador: operator ? null : 'UNKNOWN_OPERATOR',
    ubicacion: null,
  }
  const errors = REQUIRED_FIELDS.flatMap((field) => {
    const issue = cellText(source[field]) ? checks[field] : 'REQUIRED'
    return issue ? [{ row: source.row, field, code: issue }] : []
  })
  return { ...row, operator, errors }
}

function groupByTarget(rows, parsedBySource) {
  const groups = []
  for (const base of groupRows(rows, ['operador'])) {
    const targets = new Map()
    for (const source of base.rows) {
      const row = parsedBySource.get(source)
      const target = row.order ? ['existing', row.order.id] : ['input', row.orderKey]
      const key = JSON.stringify([base.key, ...target])
      if (!targets.has(key)) targets.set(key, { key, reference: base.reference, rows: [] })
      targets.get(key).rows.push(row)
    }
    groups.push(...targets.values())
  }
  return groups
}

function toScan({ source, code, scannedAt, operator }) {
  return {
    row: source.row, source, code, scannedAt: scannedAt.toISOString(),
    operatorId: operator.id, ubicacion: cellText(source.ubicacion),
  }
}

function rejected(group, errors) {
  return { ...group, valid: false, errors, record: null }
}

function toExistingGroup(group, rows, order, claimedLines) {
  const scans = []
  const errors = []
  for (const row of rows) {
    if (row.errors.length) {
      errors.push(...row.errors)
      continue
    }
    const line = row.variants
      .map((code) => order.lines.get(code)?.find(({ id }) => !claimedLines.has(id)))
      .find(Boolean)
    if (!line) {
      errors.push({ row: row.source.row, field: 'codigo_caja', code: 'BOX_NOT_PENDING' })
      continue
    }
    claimedLines.add(line.id)
    scans.push({ ...toScan(row), lineId: line.id, sku: line.sku, code: line.code })
  }
  if (scans.length === 0) return rejected(group, errors)
  return {
    ...group, valid: true, errors,
    record: { orderId: order.id, mode: order.mode, boxCount: scans.length, scans },
  }
}

function toPlanGroup({ key, reference, rows }, claimedLines) {
  const group = { key, reference, rowNumbers: rows.map(({ source }) => source.row) }
  const [first] = rows
  if (first.orderError) {
    return rejected(group, rows.map(({ source }) => ({
      row: source.row, field: 'orden_existente', code: first.orderError,
    })))
  }
  if (first.order) return toExistingGroup(group, rows, first.order, claimedLines)

  const errors = rows.flatMap((row) => row.errors)
  if (errors.length) return rejected(group, errors)
  const scans = rows.map(toScan)
  return {
    ...group, valid: true, errors,
    record: {
      orderId: null, cliente: rows.map(({ source }) => cellText(source.cliente)).find(Boolean) ?? null,
      createdAt: scans[0].scannedAt, boxCount: scans.length, scans,
    },
  }
}

export function consumesRecepcionQuota(record, tz, now) {
  return record.orderId === null &&
    recepcionImportMonth(record.createdAt, tz) === recepcionImportMonth(now, tz)
}

function applyPlanLimit(groups, { limit, used }, tz, now) {
  if (limit === null) return { groups, planLimit: { limit, used } }
  const remaining = Math.max(limit - used, 0)
  let requested = 0
  const limited = groups.map((group) => {
    if (!group.valid || !consumesRecepcionQuota(group.record, tz, now)) return group
    requested += 1
    if (requested <= remaining) return group
    return rejected(group, group.rowNumbers.map((row) => ({ row, field: null, code: 'PLAN_LIMIT_REACHED' })))
  })
  return { groups: limited, planLimit: { limit, used, remaining, requested, rejected: Math.max(requested - remaining, 0) } }
}

function summarize(groups) {
  const summary = { records: 0, groups: 0, rows: 0, rejectedRows: 0 }
  for (const group of groups) {
    const accepted = group.record?.boxCount ?? 0
    if (group.valid) {
      summary.records += 1
      summary.groups += 1
    }
    summary.rows += accepted
    summary.rejectedRows += group.rowNumbers.length - accepted
  }
  return summary
}

/**
 * Plan puro para vista previa y confirmacion.
 * ctx contiene las lecturas de loadRecepcionImportLookups, la zona IANA y el instante actual.
 */
export function buildRecepcionImportPlan(rows, ctx) {
  const error = importRowsError(rows, RECEPCION_CELL_LIMITS)
  if (error) return { error }

  const seenByDay = new Map()
  const parsedBySource = new Map(rows.map((source) => {
    const parsed = parseRecepcionImportRow(source, ctx.tz)
    const duplicate = duplicateCode(parsed, seenByDay, ctx.existingScans)
    const row = checkRow(parsed, ctx, duplicate)
    const { error: orderError, order } = row.orderKey ? findOrder(row.orderKey, ctx.orders) : {}
    return [source, { ...row, orderError, order }]
  }))
  const claimedLines = new Set()
  const planned = groupByTarget(rows, parsedBySource).map((group) => toPlanGroup(group, claimedLines))
  const { groups, planLimit } = applyPlanLimit(planned, ctx.planUsage ?? { limit: null, used: 0 }, ctx.tz, ctx.now)
  return { groups, planLimit, summary: summarize(groups) }
}
