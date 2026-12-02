import { Router } from 'express'
import { authenticateToken, loadFullUser, auditLog } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import { createPreviewHandler, commitHandlerFactory, groupErrors, rejectGroup } from '../../../shared/import/importCommit.js'
import { loadSurtidoImportLookups } from '../utils/surtidoImportData.js'
import { normalizeOrdersBlock, ordersError } from '../utils/surtidoImportOrders.js'
import { buildSurtidoImportPlan } from '../utils/surtidoImportPlan.js'
import { createSurtidoBatch, writeSurtidoOrder } from '../utils/surtidoImportWrite.js'

export const SURTIDO_CELL_LIMITS = {
  referencia: 255, orden_salida: 255, codigo_caja: 255, fecha_hora: 255, operador: 255,
  cantidad: 255, ubicacion: 255, tarima_ref: 255, notas: 1000,
}

async function planImport(req, rows, tz) {
  const lookups = await loadSurtidoImportLookups(req.tQuery, req.tenantId, rows)
  const orders = normalizeOrdersBlock(req.body.orders)
  return { plan: buildSurtidoImportPlan(rows, { ...lookups, orders, tz, now: new Date() }) }
}

function toPreviewGroup(group) {
  if (!group.record) return group
  const { orderNo, sessionExists, operatorId, operatorName, startedAt, rowCount, unitCount,
    totalExpected, alreadyScanned, willComplete } = group.record
  return { ...group, record: { orderNo, sessionExists, operatorId, operatorName, startedAt, rowCount,
    unitCount, totalExpected, alreadyScanned, willComplete } }
}

async function writeGroup(req, { batchId, group, isOutOfTime }) {
  const { reference, record } = group
  const result = await req.tTransaction((client) => writeSurtidoOrder(client, {
    tenantId: req.tenantId, batchId, reference, record, isOutOfTime,
  }))
  if (result.code || result.errors) {
    return { rejected: [rejectGroup(group, result.errors ?? groupErrors(group, result.code))] }
  }
  const { session } = result
  const entry = { reference, outbound_order_no: record.orderNo, session_id: session.id,
    session_created: session.created, status: session.status, rows: record.events.length }
  await auditLog(req, 'SURTIDO_SESSION_IMPORT', 'pick_session', session.id, { ...entry, imported: true, import_batch_id: batchId })
  return { created: [entry] }
}

const config = {
  label: 'wmshub/surtido-import', cellLimits: SURTIDO_CELL_LIMITS, auditAction: 'SURTIDO_IMPORT',
  planImport, toPreviewGroup, extraRequestError: (body) => ordersError(body.orders), createBatch: createSurtidoBatch, writeGroup,
}

export const previewSurtidoImport = createPreviewHandler(config)
export const createCommitHandler = commitHandlerFactory(config)
export const commitSurtidoImport = createCommitHandler()

const router = Router()
const canImport = [authenticateToken, loadFullUser, requirePermission('surtido.registros', 'eliminar')]
router.post('/preview', ...canImport, previewSurtidoImport)
router.post('/commit', ...canImport, commitSurtidoImport)
export default router
