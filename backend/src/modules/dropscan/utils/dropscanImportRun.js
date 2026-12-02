import { writeTarima } from './dropscanImportWrite.js'
import { rejectGroup, groupErrors, failedOutcome } from '../../../shared/import/importCommit.js'

/**
 * Escribe un grupo valido como una o varias tarimas, cada una en su transaccion.
 * Una tarima confirmada no se deshace: si una posterior falla, el resto del grupo
 * se rechaza y lo ya escrito se informa como creado (contadores exactos).
 */

const LABEL = 'dropscan-import'

const rowsOf = (tarimas) => tarimas.flatMap((tarima) => tarima.guias.map((guia) => guia.row))

// Las guias vienen en el orden del grupo (fecha), no de las filas del archivo.
const groupFrom = (group, tarimas) => ({ ...group, rowNumbers: rowsOf(tarimas) })

function duplicateErrors(guias, duplicated) {
  const taken = new Set(duplicated)
  return guias.filter((guia) => taken.has(guia.code))
    .map((guia) => ({ row: guia.row, field: 'codigo_guia', code: 'ALREADY_REGISTERED' }))
}

// En la primera tarima se revisa todo el grupo: si algo se repite, no se escribe nada.
const codesToCheck = (tarimas, index) => (
  (index === 0 ? tarimas : [tarimas[index]]).flatMap((tarima) => tarima.guias.map((guia) => guia.code))
)

function stopped(group, tarimas, errors) {
  return rejectGroup(groupFrom(group, tarimas), errors)
}

/**
 * @returns {Promise<{created: object[], rejected: object[], unavailable?: boolean}>}
 */
export async function writeDropscanGroup(req, { batchId, group, isOutOfTime }) {
  const { record, reference } = group
  const created = []
  for (let index = 0; index < record.tarimas.length; index += 1) {
    const rest = record.tarimas.slice(index)
    const restGroup = groupFrom(group, rest)
    if (index > 0 && isOutOfTime()) {
      return { created, rejected: [rejectGroup(restGroup, groupErrors(restGroup, 'NOT_PROCESSED'))] }
    }
    const { guias } = record.tarimas[index]
    let result
    try {
      result = await req.tTransaction((client) => writeTarima(client, {
        tenantId: req.tenantId, batchId, reference, record, guias, checkCodes: codesToCheck(record.tarimas, index),
      }))
    } catch (error) {
      const failed = failedOutcome(LABEL, { batchId, group: restGroup, error })
      return { ...failed, created }
    }
    if (result.duplicates) {
      const all = rest.flatMap((tarima) => tarima.guias)
      return { created, rejected: [stopped(group, rest, duplicateErrors(all, result.duplicates))] }
    }
    if (result.planLimit) {
      return { created, rejected: [rejectGroup(restGroup, groupErrors(restGroup, 'PLAN_LIMIT_REACHED'))] }
    }
    created.push({ reference, tarima_code: result.tarimaCode, rows: guias.length })
  }
  return { created, rejected: [] }
}
