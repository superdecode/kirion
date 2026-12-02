import { cellText, summarize } from '../../../shared/import/importCore.js'
import { checkBoxes, effectiveExpectedBoxes } from './surtidoImportChecks.js'
import { parseRow } from './surtidoImportRows.js'

function bucketsFor(rows) {
  const buckets = new Map()
  for (const row of rows) {
    const reference = cellText(row.referencia) || null
    const order = cellText(row.orden_salida)
    const key = JSON.stringify(reference ? ['reference', reference] : ['order', order || row.row])
    if (!buckets.has(key)) buckets.set(key, { key, reference, rows: [] })
    buckets.get(key).rows.push(row)
  }
  return [...buckets.values()]
}

function rowErrors(item, orderNo, ctx) {
  const row = item.source.row
  const errors = []
  const add = (field, code) => errors.push({ row, field, code })
  if (!item.orderNo) add('orden_salida', 'REQUIRED')
  else if (item.orderNo !== orderNo) add('orden_salida', 'MIXED_HEADER')
  else if (!ctx.orders.get(orderNo)?.expectedBoxes.length) add('orden_salida', 'ORDER_NOT_IN_SHEET')
  else if (ctx.tracking.get(orderNo) === 'cancelled') add('orden_salida', 'ORDER_CANCELLED')
  if (!item.rawCode) add('codigo_caja', 'REQUIRED')
  else if (!item.codeOk) add('codigo_caja', 'BAD_CODE')
  if (!item.quantityOk) add('cantidad', 'BAD_QUANTITY')
  if (!cellText(item.source.fecha_hora)) add('fecha_hora', 'REQUIRED')
  else if (!item.scannedAt) add('fecha_hora', 'BAD_DATE')
  else if (item.scannedAt > ctx.now) add('fecha_hora', 'FUTURE_DATE')
  if (!cellText(item.source.operador)) add('operador', 'REQUIRED')
  else if (!item.operator) add('operador', 'UNKNOWN_OPERATOR')
  return errors
}

function makeRecord({ items, order, session, expectedBoxes, canonicalByRow }) {
  const events = [...items].sort((a, b) => a.scannedAt - b.scannedAt || a.index - b.index).map((item) => ({
    row: item.source.row, rawCode: item.rawCode, code: item.code, canonical: canonicalByRow.get(item.source.row),
    quantity: item.quantity, scannedAt: item.scannedAt.toISOString(), ubicacion: item.ubicacion, tarimaRef: item.tarimaRef,
    operatorId: item.operator.id, operatorName: item.operator.name, operatorEmail: item.operator.email,
  }))
  const first = events[0]
  const totalExpected = Math.max(session?.totalExpected || 0, order.totalExpected)
  const alreadyScanned = session?.totalScanned || 0
  const unitCount = events.reduce((total, event) => total + event.quantity, 0)
  return {
    ...order, sheetExpectedBoxes: order.expectedBoxes, expectedBoxes, sessionExists: Boolean(session),
    sessionId: session?.id ?? null, operatorId: first.operatorId, operatorName: first.operatorName,
    startedAt: first.scannedAt, notes: [...new Set(items.map((item) => item.notes).filter(Boolean))].join(' | ') || null,
    totalExpected, alreadyScanned, willComplete: totalExpected > 0 && alreadyScanned + unitCount >= totalExpected,
    rowCount: events.length, unitCount, events,
  }
}

export function buildSurtidoImportPlan(rows, ctx) {
  const usedOrders = new Set()
  const { limit, used } = ctx.planUsage
  const remaining = Math.max(0, limit - used)
  let requested = 0
  let rejected = 0
  const groups = bucketsFor(rows).map((bucket) => {
    const items = bucket.rows.map((row, index) => parseRow(row, index, ctx))
    const orderNo = items[0].orderNo
    const order = ctx.orders.get(orderNo)
    const session = ctx.sessions.get(orderNo)
    const group = { key: bucket.key, reference: bucket.reference, rowNumbers: bucket.rows.map((row) => row.row) }
    const errors = items.flatMap((item) => rowErrors(item, orderNo, ctx))
    const reject = (reason) => ({ ...group, valid: false, errors: reason, record: null })
    if (errors.length) return reject(errors)
    if (usedOrders.has(orderNo)) {
      return reject(group.rowNumbers.map((row) => ({ row, field: 'orden_salida', code: 'ORDER_IN_OTHER_GROUP' })))
    }
    const expectedBoxes = effectiveExpectedBoxes(session, order)
    const checked = checkBoxes(items.map((item) => ({ ...item, row: item.source.row })), {
      expectedBoxes, okCounts: session?.okCounts || new Map(),
    })
    if (checked.errors.length) return reject(checked.errors)
    usedOrders.add(orderNo)
    if (!ctx.tracking.has(orderNo) && limit != null && ++requested > remaining) {
      rejected += 1
      return reject(group.rowNumbers.map((row) => ({ row, field: null, code: 'PLAN_LIMIT_REACHED' })))
    }
    const record = makeRecord({ items, order, session, expectedBoxes, canonicalByRow: checked.canonicalByRow })
    return { ...group, valid: true, errors: [], record }
  })
  return {
    groups,
    summary: { ...summarize(groups), groups: groups.filter((group) => group.valid).length },
    planLimit: limit == null ? ctx.planUsage : { limit, used, remaining, requested, rejected },
  }
}
