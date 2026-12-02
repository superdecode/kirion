import { Router } from 'express'
import { authenticateToken, loadFullUser } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import { createPreviewHandler, commitHandlerFactory } from '../../../shared/import/importCommit.js'
import { buildDespachoImportPlan } from '../utils/despachoImportPlan.js'
import { loadDespachoImportLookups } from '../utils/despachoImportData.js'
import { createDespachoBatch } from '../utils/despachoImportWrite.js'
import { writeDespachoGroup } from '../utils/despachoImportRun.js'

// Largo maximo de cada celda de texto del archivo (no hay columna de notas).
// Copia gemela en el frontend (modulo Despacho, import); ambos tests comparan las dos tablas.
const TEXT_CELL = 255
export const DESPACHO_CELL_LIMITS = Object.fromEntries(
  [
    'referencia', 'tipo', 'conductor', 'unidad', 'fecha_salida', 'destino',
    'orden_salida', 'codigo_caja', 'fecha_hora', 'operador', 'tarima_ref',
  ].map((key) => [key, TEXT_CELL])
)

/**
 * Importacion de folios de Despacho (cerrados, con sus cajas) capturados fuera del sistema.
 * Vista previa y confirmacion comparten el bucle de shared/import/importCommit.js.
 */

async function planImport(req, rows, tz) {
  const { planUsage, ...lookups } = await loadDespachoImportLookups(req.tQuery, req.tenantId, rows)
  const plan = buildDespachoImportPlan(rows, { ...lookups, planUsage, tz, now: new Date() })
  return { plan, extra: { planLimit: describePlanLimit(planUsage, plan) } }
}

// Sin limite: solo el uso. Con limite: lo que el archivo pide, lo que queda y lo que no cabe
// (los folios que exceden vienen rechazados con PLAN_LIMIT_REACHED), para avisar en la vista previa.
function describePlanLimit(planUsage, plan) {
  if (planUsage.limit === null || planUsage.limit === undefined) return planUsage
  const rejected = plan.groups.filter((group) => group.errors.some((error) => error.code === 'PLAN_LIMIT_REACHED')).length
  return {
    ...planUsage,
    remaining: Math.max(planUsage.limit - planUsage.used, 0),
    requested: plan.summary.records + rejected,
    rejected,
  }
}

function toPreviewGroup(group) {
  if (!group.record) return group
  const { orders, ...record } = group.record
  const counts = orders.map((order) => ({ orderNo: order.orderNo, boxCount: order.scans.length }))
  return { ...group, record: { ...record, orderCount: counts.length, orders: counts } }
}

const config = {
  label: 'despacho/folios/import',
  cellLimits: DESPACHO_CELL_LIMITS,
  auditAction: 'DESPACHO_IMPORT',
  planImport,
  toPreviewGroup,
  createBatch: createDespachoBatch,
  writeGroup: writeDespachoGroup,
}

export const previewDespachoImport = createPreviewHandler(config)

/** @param {{clock?: () => number, budgetMs?: number}} [options] */
export const createCommitHandler = commitHandlerFactory(config)

export const commitDespachoImport = createCommitHandler()

const router = Router()
// Mismo nivel que el boton de eliminar folios: despacho.folios, eliminar (no el helper
// requireDespachoValidar, que tambien admite despacho.validar y despacho.ordenes).
const canImport = [authenticateToken, loadFullUser, requirePermission('despacho.folios', 'eliminar')]

router.post('/preview', ...canImport, previewDespachoImport)
router.post('/commit', ...canImport, commitDespachoImport)

export default router
