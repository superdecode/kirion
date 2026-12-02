import { localDay } from '../../../shared/import/importCore.js'

/**
 * Reglas puras de duplicados y de ordenes de Despacho. Las usan el plan (vista previa)
 * y la revalidacion de la escritura, para que ambos decidan igual.
 */

/**
 * La captura solo rechaza ordenes canceladas al armar un folio por_destino (puede partir
 * una orden entre varios folios); por_orden mantiene la regla de POST /: una orden en otro
 * folio activo tampoco entra. Las cajas siguen con sus propias reglas de duplicados.
 *
 * @param {Map<string, 'cancelled' | 'folio'>} conflicts por numero de orden
 * @param {string | null} orderNo
 * @param {string} tipo 'por_orden' o 'por_destino'
 * @returns {string | null}
 */
export function orderConflictCode(conflicts, orderNo, tipo) {
  if (!orderNo) return null
  const reason = conflicts.get(orderNo)
  if (!reason) return null
  if (reason === 'cancelled') return 'ORDER_CANCELLED'
  return tipo === 'por_destino' ? null : 'ORDER_IN_ACTIVE_FOLIO'
}

/**
 * Cajas ya escaneadas en folios no cancelados: la del mismo dia local de la fila (el dia
 * sale de la fecha ORIGINAL de la fila) y, para una orden concreta, la ya validada en
 * cualquier dia. Igual que POST /:id/scans de la captura.
 *
 * @param {{validatedAt: string | Date, orderNo: string | null}[]} entries
 * @param {{scannedAt: Date, orderNo: string | null}} parsed
 * @returns {string | null}
 */
export function existingScanCode(entries, parsed, tz) {
  const day = localDay(parsed.scannedAt, tz)
  if (entries.some((entry) => localDay(entry.validatedAt, tz) === day)) return 'DUPLICATE_CROSS_FOLIO'
  if (parsed.orderNo && entries.some((entry) => entry.orderNo === parsed.orderNo)) return 'DUPLICATE_ORDER_BOX'
  return null
}

/**
 * Repeticiones dentro del archivo. Cada fila se compara con las anteriores del archivo:
 * en su mismo folio (cualquier dia) es DUPLICATE_IN_FILE; en otro folio, mismo dia local
 * DUPLICATE_CROSS_FOLIO y misma orden DUPLICATE_ORDER_BOX.
 *
 * @param {{index: number, code: string, codeOk: boolean, scannedAt: Date | null, orderNo: string | null}[]} parsedRows
 * @param {Map<object, string>} groupOf grupo de cada fila
 * @returns {Map<object, string>} codigo de error por fila
 */
export function fileDuplicateCodes(parsedRows, groupOf, tz) {
  const seen = new Map()
  const found = new Map()
  for (const parsed of parsedRows) {
    if (!parsed.codeOk) continue
    const earlier = seen.get(parsed.code) || []
    const code = fileDuplicateCode(earlier, parsed, groupOf, tz)
    if (code) found.set(parsed, code)
    seen.set(parsed.code, [...earlier, parsed])
  }
  return found
}

function fileDuplicateCode(earlier, parsed, groupOf, tz) {
  const mine = groupOf.get(parsed)
  if (earlier.some((other) => groupOf.get(other) === mine)) return 'DUPLICATE_IN_FILE'
  const others = earlier.filter((other) => groupOf.get(other) !== mine)
  if (parsed.scannedAt && others.some((o) => o.scannedAt && localDay(o.scannedAt, tz) === localDay(parsed.scannedAt, tz))) {
    return 'DUPLICATE_CROSS_FOLIO'
  }
  if (parsed.orderNo && others.some((o) => o.orderNo === parsed.orderNo)) return 'DUPLICATE_ORDER_BOX'
  return null
}
