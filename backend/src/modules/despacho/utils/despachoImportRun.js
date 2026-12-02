import { writeFolio } from './despachoImportWrite.js'
import { auditLog } from '../../../shared/middleware/auth.js'
import { rejectGroup, groupErrors } from '../../../shared/import/importCommit.js'

/**
 * Escribe un grupo valido como un folio cerrado, en su propia transaccion. El grupo entra
 * entero o no entra. Tras confirmar, deja en la bitacora del folio los mismos eventos que
 * deja la captura (crear y cerrar), marcados como importados.
 */

async function auditFolio(req, { batchId, group, result }) {
  const { record } = group
  const base = { folio_numero: result.folio.folio_numero, imported: true, import_batch_id: batchId }
  await auditLog(req, 'DESPACHO_FOLIO_CREATE', 'dispatch_folio', result.folio.id, {
    ...base, tipo: record.tipo, orders_added: result.orders,
  })
  await auditLog(req, 'DESPACHO_FOLIO_CERRAR', 'dispatch_folio', result.folio.id, base)
}

/**
 * @returns {Promise<{created: object[], rejected: object[]}>}
 */
export async function writeDespachoGroup(req, { tz, batchId, group, isOutOfTime }) {
  const { record, reference } = group
  const result = await req.tTransaction((client) => writeFolio(client, {
    tenantId: req.tenantId, batchId, tz, reference, record, isOutOfTime,
  }))
  if (result.notProcessed) return { rejected: [rejectGroup(group, groupErrors(group, 'NOT_PROCESSED'))] }
  if (result.planLimit) {
    return { created: [], rejected: [rejectGroup(group, groupErrors(group, 'PLAN_LIMIT_REACHED'))] }
  }
  if (result.errors) return { created: [], rejected: [rejectGroup(group, result.errors)] }
  await auditFolio(req, { batchId, group, result })
  return { created: [{ reference, folio_numero: result.folio.folio_numero, rows: result.boxes }], rejected: [] }
}
