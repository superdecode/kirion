import { isDatabaseUnavailableError } from '../../config/database.js'
import { auditLog } from '../middleware/auth.js'
import { importRowsError, importRequestTooLarge, importTimezone, importFileName, sendImportError } from './importRequest.js'

/**
 * Bucle comun de la vista previa y la confirmacion de un importador de registros
 * externos: presupuesto de tiempo, lote con contadores, auditoria y NOT_PROCESSED.
 * Las reglas de cada modulo llegan por `config`; aqui no hay ninguna.
 */

// Margen bajo los 120 s de maxDuration (vercel.json) para terminar y responder.
export const COMMIT_TIME_BUDGET_MS = 90_000

// Las filas del grupo sin error propio (el grupo se rechaza entero por otra fila)
// reciben GROUP_REJECTED, para que ninguna fila rechazada quede sin motivo.
function withGroupRejected(group, errors) {
  const covered = new Set(errors.map((error) => error.row))
  const filler = group.rowNumbers
    .filter((row) => !covered.has(row))
    .map((row) => ({ row, field: null, code: 'GROUP_REJECTED' }))
  if (filler.length === 0) return errors
  const order = new Map(group.rowNumbers.map((row, index) => [row, index]))
  return [...errors, ...filler].sort((a, b) => order.get(a.row) - order.get(b.row))
}

export const rejectGroup = (group, errors) => (
  { ...group, valid: false, errors: withGroupRejected(group, errors), record: null }
)

export const groupErrors = (group, code) => group.rowNumbers.map((row) => ({ row, field: null, code }))

/**
 * Resultado de un grupo cuya escritura fallo: lo rechaza completo con un error
 * generico (el detalle solo va al log del servidor).
 */
export function failedOutcome(label, { batchId, group, error }) {
  console.error(`${label} group error (batch ${batchId}, rows ${group.rowNumbers[0]}+):`, error)
  return {
    created: [],
    rejected: [rejectGroup(group, groupErrors(group, 'IMPORT_FAILED'))],
    unavailable: isDatabaseUnavailableError(error),
  }
}

async function importGroup(config, req, args) {
  const { batchId, group } = args
  try {
    return await config.writeGroup(req, args)
  } catch (error) {
    return failedOutcome(config.label, { batchId, group, error })
  }
}

async function importGroups(config, req, { tz, batchId, groups, isOutOfTime }) {
  const outcomes = []
  let databaseDown = false
  // En serie: cada grupo toma el mismo lock y debe ver lo que confirmaron los anteriores.
  for (const group of groups) {
    if (!group.valid) {
      outcomes.push({ rejected: [group] })
    } else if (databaseDown || isOutOfTime()) {
      outcomes.push({ rejected: [rejectGroup(group, groupErrors(group, 'NOT_PROCESSED'))] })
    } else {
      const outcome = await importGroup(config, req, { tz, batchId, group, isOutOfTime })
      databaseDown = Boolean(outcome.unavailable)
      outcomes.push(outcome)
    }
  }
  return {
    created: outcomes.flatMap((outcome) => outcome.created || []),
    rejected: outcomes.flatMap((outcome) => outcome.rejected || []),
  }
}

function resultDetails(totalRows, created) {
  const createdRows = created.reduce((total, record) => total + record.rows, 0)
  return { created_records: created.length, created_rows: createdRows, rejected_rows: totalRows - createdRows }
}

async function runImport(config, req, isOutOfTime) {
  const { rows } = req.body
  const tz = importTimezone(req)
  const fileName = importFileName(req.body.file_name)
  const { plan } = await config.planImport(req, rows, tz)
  const batchId = await req.tTransaction((client) => config.createBatch(client, {
    tenantId: req.tenantId, fileName, totalRows: rows.length, importedBy: req.user.id,
  }))
  const summary = { file_name: fileName, total_rows: rows.length }
  const audit = (details) => auditLog(req, config.auditAction, 'import_batch', batchId, details)
  // Antes de los grupos: queda rastro aunque la funcion se corte a la mitad.
  await audit({ phase: 'started', ...summary })
  const { created, rejected } = await importGroups(config, req, { tz, batchId, groups: plan.groups, isOutOfTime })
  await audit({ phase: 'finished', ...summary, ...resultDetails(rows.length, created) })
  return { batch_id: batchId, created, rejected }
}

/**
 * @param {object} config
 * @param {string} config.label texto de los mensajes de log
 * @param {Record<string, number>} config.cellLimits largo maximo por columna
 * @param {(req, rows, tz) => Promise<{plan: {groups: object[]}, extra?: object}>} config.planImport
 * @param {(group: object) => object} [config.toPreviewGroup]
 */
export function createPreviewHandler(config) {
  return async (req, res) => {
    if (importRequestTooLarge(req)) return sendImportError(res, 413, 'REQUEST_TOO_LARGE')
    const rows = req.body?.rows
    const invalid = importRowsError(rows, config.cellLimits)
    if (invalid) return sendImportError(res, 400, invalid)
    const extraError = config.extraRequestError?.(req.body)
    if (extraError) return sendImportError(res, 400, extraError)
    try {
      const { plan, extra } = await config.planImport(req, rows, importTimezone(req))
      const toPreview = config.toPreviewGroup || ((group) => group)
      return res.json({ success: true, data: { ...plan, ...extra, groups: plan.groups.map(toPreview) } })
    } catch (err) {
      console.error(`POST ${config.label}/preview error:`, err)
      return sendImportError(res, 500, 'IMPORT_FAILED')
    }
  }
}

/**
 * @param {object} config ademas de lo de createPreviewHandler:
 * @param {string} config.auditAction accion de auditoria (p. ej. INVENTARIO_IMPORT)
 * @param {(client, args: object) => Promise<string>} config.createBatch devuelve el id del lote
 * @param {(req, args: {tz: string, batchId: string, group: object, isOutOfTime: () => boolean}) =>
 *   Promise<{created?: object[], rejected?: object[], unavailable?: boolean}>} config.writeGroup
 *   cada `created` lleva `rows`; lo que lance se rechaza como IMPORT_FAILED.
 * @returns {(options?: {clock?: () => number, budgetMs?: number}) => Function} reloj en ms;
 *   pasado el presupuesto no se empiezan mas grupos.
 */
export function commitHandlerFactory(config) {
  return ({ clock = Date.now, budgetMs = COMMIT_TIME_BUDGET_MS } = {}) => async (req, res) => {
    const startedAt = clock()
    if (importRequestTooLarge(req)) return sendImportError(res, 413, 'REQUEST_TOO_LARGE')
    const invalid = importRowsError(req.body?.rows, config.cellLimits)
    if (invalid) return sendImportError(res, 400, invalid)
    const extraError = config.extraRequestError?.(req.body)
    if (extraError) return sendImportError(res, 400, extraError)
    try {
      const data = await runImport(config, req, () => clock() - startedAt >= budgetMs)
      return res.json({ success: true, data })
    } catch (err) {
      console.error(`POST ${config.label}/commit error:`, err)
      return sendImportError(res, 500, 'IMPORT_FAILED')
    }
  }
}
