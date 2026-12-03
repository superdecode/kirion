import { Router } from 'express'
import { authenticateToken, loadFullUser } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import { commitHandlerFactory, createPreviewHandler } from '../../../shared/import/importCommit.js'
import { loadRecepcionImportLookups } from '../utils/recepcionImportData.js'
import { buildRecepcionImportPlan } from '../utils/recepcionImportPlan.js'
import { RECEPCION_CELL_LIMITS } from '../utils/recepcionImportRows.js'
import { writeRecepcionGroup } from '../utils/recepcionImportRun.js'
import { createRecepcionBatch } from '../utils/recepcionImportWrite.js'

async function planImport(req, rows, tz, countQuota = true) {
  const now = new Date()
  const lookups = await loadRecepcionImportLookups(req.tQuery, req.tenantId, rows, tz, now, { countQuota })
  return { plan: buildRecepcionImportPlan(rows, { ...lookups, tz, now }) }
}

function toPreviewGroup(group) {
  if (!group.record) return group
  const { scans, ...record } = group.record
  return { ...group, record }
}

const config = {
  label: 'recepcion/orders/import',
  cellLimits: RECEPCION_CELL_LIMITS,
  auditAction: 'RECEPCION_IMPORT',
  planImport,
  toPreviewGroup,
  createBatch: createRecepcionBatch,
  writeGroup: writeRecepcionGroup,
}

export const previewRecepcionImport = createPreviewHandler(config)
// El cupo se asigna en la transaccion de cada grupo, despues del lock y de los grupos confirmados.
export const createCommitHandler = commitHandlerFactory({
  ...config,
  planImport: (req, rows, tz) => planImport(req, rows, tz, false),
})
export const commitRecepcionImport = createCommitHandler()

const router = Router()
const canImport = [authenticateToken, loadFullUser, requirePermission('recepcion.recibir', 'eliminar')]
router.post('/preview', ...canImport, previewRecepcionImport)
router.post('/commit', ...canImport, commitRecepcionImport)

export default router
