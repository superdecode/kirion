import { Router } from 'express'
import { authenticateToken, loadFullUser } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import { createPreviewHandler, commitHandlerFactory } from '../../../shared/import/importCommit.js'
import { buildDropscanImportPlan } from '../utils/dropscanImportPlan.js'
import { loadDropscanImportLookups } from '../utils/dropscanImportData.js'
import { createDropscanBatch } from '../utils/dropscanImportWrite.js'
import { writeDropscanGroup } from '../utils/dropscanImportRun.js'

// Largo maximo de cada celda de texto del archivo (no hay columna de notas).
// Copia gemela en el frontend (modulo DropScan, import); ambos tests comparan las dos tablas.
const TEXT_CELL = 255
export const DROPSCAN_CELL_LIMITS = Object.fromEntries(
  ['referencia', 'empresa', 'canal', 'fecha_hora', 'operador', 'codigo_guia', 'peso_kg'].map((key) => [key, TEXT_CELL])
)

/**
 * Importacion de tarimas de DropScan capturadas fuera del sistema.
 * Vista previa y confirmacion comparten el bucle de shared/import/importCommit.js.
 */

async function planImport(req, rows, tz) {
  const { planUsage, ...lookups } = await loadDropscanImportLookups(req.tQuery, req.tenantId, rows)
  const plan = buildDropscanImportPlan(rows, { ...lookups, tz, now: new Date() })
  return { plan, extra: { guiasPerTarima: lookups.guiasPerTarima, planLimit: planUsage } }
}

function toPreviewGroup(group) {
  if (!group.record) return group
  const { tarimas, ...record } = group.record
  const counts = tarimas.map((tarima) => ({ guideCount: tarima.guias.length }))
  const guideCount = counts.reduce((total, tarima) => total + tarima.guideCount, 0)
  return { ...group, record: { ...record, guideCount, tarimaCount: counts.length, tarimas: counts } }
}

const config = {
  label: 'dropscan/tarimas/import',
  cellLimits: DROPSCAN_CELL_LIMITS,
  auditAction: 'DROPSCAN_IMPORT',
  planImport,
  toPreviewGroup,
  createBatch: createDropscanBatch,
  writeGroup: writeDropscanGroup,
}

export const previewDropscanImport = createPreviewHandler(config)

/** @param {{clock?: () => number, budgetMs?: number}} [options] */
export const createCommitHandler = commitHandlerFactory(config)

export const commitDropscanImport = createCommitHandler()

const router = Router()
const canImport = [authenticateToken, loadFullUser, requirePermission('dropscan.tarimas', 'eliminar')]

router.post('/preview', ...canImport, previewDropscanImport)
router.post('/commit', ...canImport, commitDropscanImport)

export default router
