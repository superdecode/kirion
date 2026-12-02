import { compactCanonicalCode, indexExpectedBoxes, parsePositiveInt } from './pickBoxes.js'

/**
 * Regla de cajas de la importacion (las de POST /scan-event con scan_result 'ok'):
 * pertenecer a la orden, no pasar de la cantidad esperada. La usan el plan (vista
 * previa) y la revalidacion dentro de la transaccion, para que decidan igual.
 */

// Eventos ok previos que cuentan para una caja: los guardados bajo su canonico o bajo
// el codigo escaneado (findExistingOkEvent compara ambos).
function existingCount(okCounts, canonical, codes) {
  const keys = new Set([canonical, ...codes].map(compactCanonicalCode).filter(Boolean))
  return [...keys].reduce((total, key) => total + (okCounts.get(key) || 0), 0)
}

function boxError(match, item, existing, inFile) {
  const allowed = parsePositiveInt(match.quantity, 1)
  if (existing >= allowed) return 'ALREADY_VALIDATED'
  if (inFile) return 'DUPLICATE_IN_FILE'
  return existing + item.quantity > allowed ? 'QUANTITY_EXCEEDED' : null
}

/**
 * @param {{row: number, code: string, quantity: number}[]} items cajas del grupo, en orden de archivo
 * @param {{expectedBoxes: object[], okCounts: Map<string, number>}} state
 * @returns {{errors: {row: number, field: string, code: string}[], canonicalByRow: Map<number, string>}}
 */
export function checkBoxes(items, { expectedBoxes, okCounts }) {
  const byCode = indexExpectedBoxes(expectedBoxes)
  const inFile = new Set()
  const errors = []
  const canonicalByRow = new Map()
  for (const item of items) {
    const match = byCode.get(compactCanonicalCode(item.code))
    const code = !match ? 'BOX_NOT_IN_ORDER' : (match.ambiguous ? 'AMBIGUOUS_BOX_CODE' : null)
      || boxError(match, item, existingCount(okCounts, match.canonical, [...match.codes, item.code]), inFile.has(match.canonical))
    if (code) {
      errors.push({ row: item.row, field: 'codigo_caja', code })
    } else {
      inFile.add(match.canonical)
      canonicalByRow.set(item.row, match.canonical)
    }
  }
  return { errors, canonicalByRow }
}

/** Snapshot con el que se validan las cajas: el de la sesion si ya tiene uno, si no el de la hoja. */
export const effectiveExpectedBoxes = (session, order) => (
  session?.expectedBoxes?.length ? session.expectedBoxes : order.expectedBoxes
)
