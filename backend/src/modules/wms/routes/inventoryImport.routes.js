import { Router } from 'express'
import { authenticateToken, loadFullUser } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import {
  createPreviewHandler, commitHandlerFactory, rejectGroup,
} from '../../../shared/import/importCommit.js'
import { buildInventoryImportPlan } from '../utils/inventoryImportPlan.js'
import { loadInventoryImportLookups } from '../utils/inventoryImportData.js'
import { createImportBatch, writeImportGroup } from '../utils/inventoryImportWrite.js'

// Largo maximo de cada celda de texto; sku, product_name y cell_no los recorta el plan.
// Copia gemela en frontend/src/modules/Inventario/import/inventoryImportLimits.js;
// ambos tests comparan las dos tablas, cambiar una obliga a cambiar la otra.
const TEXT_CELL = 255
export const INVENTORY_CELL_LIMITS = Object.fromEntries([
  ...['codigo', 'codigo_2', 'referencia', 'ubicacion_origen', 'ubicacion_destino', 'operador', 'tipo', 'estado', 'fecha_hora']
    .map((key) => [key, TEXT_CELL]),
  ['notas', 1000],
])

/**
 * Importacion de tarimas de inventario capturadas fuera del sistema.
 * La captura de inventario no aplica limite de plan, y esta tampoco.
 * Vista previa y confirmacion comparten el bucle de shared/import/importCommit.js.
 */

async function planImport(req, rows, tz) {
  const lookups = await loadInventoryImportLookups(req.tQuery, req.tenantId, rows, tz)
  return { plan: buildInventoryImportPlan(rows, { ...lookups, tz, now: new Date() }) }
}

function toPreviewGroup(group) {
  if (!group.record) return group
  const { scans, ...record } = group.record
  return { ...group, record: { ...record, scanCount: scans.length } }
}

// record.scans conserva el orden de group.rowNumbers.
const duplicateErrors = (group, positions) => positions.map(
  (position) => ({ row: group.rowNumbers[position], field: 'codigo', code: 'ALREADY_REGISTERED' })
)

async function writeGroup(req, { tz, batchId, group }) {
  const result = await req.tTransaction(
    (client) => writeImportGroup(client, { tenantId: req.tenantId, tz, batchId, group })
  )
  if (result.duplicates) return { rejected: [rejectGroup(group, duplicateErrors(group, result.duplicates))] }
  return { created: [{ reference: group.reference, tarima_code: result.tarimaCode, rows: group.rowNumbers.length }] }
}

const config = {
  label: 'wmshub/inventory-import',
  cellLimits: INVENTORY_CELL_LIMITS,
  auditAction: 'INVENTARIO_IMPORT',
  planImport,
  toPreviewGroup,
  createBatch: createImportBatch,
  writeGroup,
}

export const previewInventoryImport = createPreviewHandler(config)

/**
 * @param {{clock?: () => number, budgetMs?: number}} [options] reloj en ms; pasado
 *   el presupuesto no se empiezan mas grupos.
 */
export const createCommitHandler = commitHandlerFactory(config)

export const commitInventoryImport = createCommitHandler()

const router = Router()
const canImport = [authenticateToken, loadFullUser, requirePermission('inventario.registros', 'eliminar')]

router.post('/preview', ...canImport, previewInventoryImport)
router.post('/commit', ...canImport, commitInventoryImport)

export default router
