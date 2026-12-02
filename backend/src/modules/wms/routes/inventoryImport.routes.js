import { Router } from 'express'
import { isDatabaseUnavailableError } from '../../../config/database.js'
import { authenticateToken, loadFullUser, auditLog } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import {
  importRowsError, importTimezone, importFileName, sendImportError,
} from '../../../shared/import/importRequest.js'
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

// Margen bajo los 120 s de maxDuration (vercel.json) para terminar y responder.
const COMMIT_TIME_BUDGET_MS = 90_000

/**
 * Importacion de tarimas de inventario capturadas fuera del sistema.
 * La captura de inventario no aplica limite de plan, y esta tampoco.
 */

async function planImport(req, rows, tz) {
  const lookups = await loadInventoryImportLookups(req.tQuery, req.tenantId, rows, tz)
  return buildInventoryImportPlan(rows, { ...lookups, tz, now: new Date() })
}

function toPreviewGroup(group) {
  if (!group.record) return group
  const { scans, ...record } = group.record
  return { ...group, record: { ...record, scanCount: scans.length } }
}

const rejectGroup = (group, errors) => ({ ...group, valid: false, errors, record: null })

// record.scans conserva el orden de group.rowNumbers.
const duplicateErrors = (group, positions) => positions.map(
  (position) => ({ row: group.rowNumbers[position], field: 'codigo', code: 'ALREADY_REGISTERED' })
)

const groupErrors = (group, code) => group.rowNumbers.map((row) => ({ row, field: null, code }))

async function importGroup(req, { tz, batchId, group }) {
  try {
    const result = await req.tTransaction(
      (client) => writeImportGroup(client, { tenantId: req.tenantId, tz, batchId, group })
    )
    if (result.duplicates) return { rejected: rejectGroup(group, duplicateErrors(group, result.duplicates)) }
    return {
      created: { reference: group.reference, tarima_code: result.tarimaCode, rows: group.rowNumbers.length },
    }
  } catch (err) {
    console.error(`inventory-import group error (batch ${batchId}, rows ${group.rowNumbers[0]}+):`, err)
    return {
      rejected: rejectGroup(group, groupErrors(group, 'IMPORT_FAILED')),
      unavailable: isDatabaseUnavailableError(err),
    }
  }
}

async function importGroups(req, { tz, batchId, groups, isOutOfTime }) {
  const outcomes = []
  let databaseDown = false
  // En serie: cada grupo toma el mismo lock y debe ver lo que confirmaron los anteriores.
  for (const group of groups) {
    if (!group.valid) {
      outcomes.push({ rejected: group })
    } else if (databaseDown || isOutOfTime()) {
      outcomes.push({ rejected: rejectGroup(group, groupErrors(group, 'NOT_PROCESSED')) })
    } else {
      const outcome = await importGroup(req, { tz, batchId, group })
      databaseDown = Boolean(outcome.unavailable)
      outcomes.push(outcome)
    }
  }
  return {
    created: outcomes.flatMap((outcome) => outcome.created || []),
    rejected: outcomes.flatMap((outcome) => outcome.rejected || []),
  }
}

const auditImport = (req, batchId, details) => (
  auditLog(req, 'INVENTARIO_IMPORT', 'import_batch', batchId, details)
)

function resultDetails(totalRows, created) {
  const createdRows = created.reduce((total, record) => total + record.rows, 0)
  return { created_records: created.length, created_rows: createdRows, rejected_rows: totalRows - createdRows }
}

async function runImport(req, isOutOfTime) {
  const { rows } = req.body
  const tz = importTimezone(req)
  const fileName = importFileName(req.body.file_name)
  const plan = await planImport(req, rows, tz)
  const batchId = await req.tTransaction((client) => createImportBatch(client, {
    tenantId: req.tenantId, fileName, totalRows: rows.length, importedBy: req.user.id,
  }))
  const summary = { file_name: fileName, total_rows: rows.length }
  // Antes de los grupos: queda rastro aunque la funcion se corte a la mitad.
  await auditImport(req, batchId, { phase: 'started', ...summary })
  const { created, rejected } = await importGroups(req, { tz, batchId, groups: plan.groups, isOutOfTime })
  await auditImport(req, batchId, { phase: 'finished', ...summary, ...resultDetails(rows.length, created) })
  return { batch_id: batchId, created, rejected }
}

export async function previewInventoryImport(req, res) {
  const rows = req.body?.rows
  const invalid = importRowsError(rows, INVENTORY_CELL_LIMITS)
  if (invalid) return sendImportError(res, 400, invalid)
  try {
    const plan = await planImport(req, rows, importTimezone(req))
    return res.json({ success: true, data: { ...plan, groups: plan.groups.map(toPreviewGroup) } })
  } catch (err) {
    console.error('POST wmshub/inventory-import/preview error:', err)
    return sendImportError(res, 500, 'IMPORT_FAILED')
  }
}

/**
 * @param {{clock?: () => number, budgetMs?: number}} [options] reloj en ms; pasado
 *   el presupuesto no se empiezan mas grupos.
 */
export function createCommitHandler({ clock = Date.now, budgetMs = COMMIT_TIME_BUDGET_MS } = {}) {
  return async (req, res) => {
    const startedAt = clock()
    const invalid = importRowsError(req.body?.rows, INVENTORY_CELL_LIMITS)
    if (invalid) return sendImportError(res, 400, invalid)
    try {
      const data = await runImport(req, () => clock() - startedAt >= budgetMs)
      return res.json({ success: true, data })
    } catch (err) {
      console.error('POST wmshub/inventory-import/commit error:', err)
      return sendImportError(res, 500, 'IMPORT_FAILED')
    }
  }
}

export const commitInventoryImport = createCommitHandler()

const router = Router()
const canImport = [authenticateToken, loadFullUser, requirePermission('inventario.registros', 'eliminar')]

router.post('/preview', ...canImport, previewInventoryImport)
router.post('/commit', ...canImport, commitInventoryImport)

export default router
