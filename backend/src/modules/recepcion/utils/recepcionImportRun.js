import { auditLog } from '../../../shared/middleware/auth.js'
import { groupErrors, rejectGroup } from '../../../shared/import/importCommit.js'
import { loadRecepcionImportLookups } from './recepcionImportData.js'
import { buildRecepcionImportPlan, consumesRecepcionQuota } from './recepcionImportPlan.js'
import { hasValidationMode } from './recepcionImportRows.js'
import {
  finishRecepcionImportGroup, insertRecepcionLines, insertRecepcionOrder, lockExistingRecepcionOrder,
  lockRecepcionFolio, lockRecepcionImport, validatePendingRecepcionLines,
} from './recepcionImportWrite.js'

class RejectedDuringWrite extends Error {
  constructor(code, field = null) {
    super(code)
    this.field = field
  }
}

function ensureTime(isOutOfTime) {
  if (isOutOfTime()) throw new RejectedDuringWrite('NOT_PROCESSED')
}

async function revalidateGroup(client, { tenantId, tz, group, isOutOfTime }) {
  const { record } = group
  const now = new Date()
  const rows = record.scans.map(({ source }) => source)
  const countQuota = consumesRecepcionQuota(record, tz, now)
  const lookups = await loadRecepcionImportLookups((...args) => client.query(...args), tenantId, rows, tz, now, { countQuota })
  ensureTime(isOutOfTime)
  const plan = buildRecepcionImportPlan(rows, { ...lookups, tz, now })
  const errors = [...group.errors]
  const scans = []
  for (const candidate of plan.groups) {
    errors.push(...candidate.errors)
    if (!candidate.valid) continue
    if (candidate.record.orderId === record.orderId) scans.push(...candidate.record.scans)
    else errors.push(...candidate.record.scans.map(({ row }) => ({ row, field: 'orden_existente', code: 'UNKNOWN_ORDER' })))
  }
  return { errors, scans }
}

async function writeGroup(client, ctx) {
  const { group, tenantId, isOutOfTime } = ctx
  const { record, reference } = group
  await lockRecepcionImport(client, tenantId)
  ensureTime(isOutOfTime)

  let day
  if (record.orderId === null) {
    day = new Date().toISOString().slice(0, 10)
    await lockRecepcionFolio(client, tenantId, day)
    ensureTime(isOutOfTime)
  }

  const { scans, errors } = await revalidateGroup(client, ctx)
  if (scans.length === 0) return { errors }

  let order
  let accepted
  if (record.orderId === null) {
    order = await insertRecepcionOrder(client, { ...ctx, day, reference, record })
    accepted = await insertRecepcionLines(client, { ...ctx, orderId: order.id, scans })
  } else {
    const ids = await validatePendingRecepcionLines(client, { ...ctx, orderId: record.orderId, scans })
    accepted = scans.filter(({ lineId }) => ids.has(lineId))
    for (const { lineId, row } of scans) {
      if (!ids.has(lineId)) errors.push({ row, field: 'codigo_caja', code: 'BOX_NOT_PENDING' })
    }
    if (accepted.length === 0) return { errors }
    order = await lockExistingRecepcionOrder(client, tenantId, record.orderId)
    if (!order) throw new RejectedDuringWrite('UNKNOWN_ORDER', 'orden_existente')
    if (order.estado === 'cancelado') throw new RejectedDuringWrite('ORDER_CANCELLED', 'orden_existente')
    if (!hasValidationMode(order.mode)) throw new RejectedDuringWrite('ORDER_VALIDATION_MODE_REQUIRED', 'orden_existente')
  }

  ensureTime(isOutOfTime)
  await finishRecepcionImportGroup(client, { ...ctx, orderId: order.id, scans: accepted })
  return { order, accepted, errors }
}

export async function writeRecepcionGroup(req, { tz, batchId, group, isOutOfTime }) {
  let result
  try {
    result = await req.tTransaction((client) => writeGroup(client, {
      tenantId: req.tenantId, batchId, tz, group, isOutOfTime, importedBy: req.user.id,
    }))
  } catch (error) {
    if (!(error instanceof RejectedDuringWrite)) throw error
    const errors = groupErrors(group, error.message).map((item) => ({ ...item, field: error.field }))
    return { rejected: [rejectGroup(group, errors)] }
  }

  const { order, accepted, errors } = result
  if (!order) return { rejected: [rejectGroup(group, errors)] }

  if (group.record.orderId === null) {
    await auditLog(req, 'RECEPCION_ORDER_CREATE', 'inbound_orders', order.id, {
      folio: order.folio, total_cajas: accepted.length, imported: true, import_batch_id: batchId,
    })
  }
  const created = [{ reference: group.reference, order_id: order.id, folio: order.folio, rows: accepted.length }]
  const written = new Set(accepted.map(({ row }) => row))
  const rowNumbers = group.rowNumbers.filter((row) => !written.has(row))
  return { created, rejected: rowNumbers.length ? [rejectGroup({ ...group, rowNumbers }, errors)] : [] }
}
