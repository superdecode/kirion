/**
 * Rango de fechas de Folios al cambiar el interruptor Importados. Lo importado
 * conserva la fecha de salida del archivo, asi que al activarlo se quita el rango
 * para verlo todo; al desactivarlo se restaura el rango guardado.
 *
 * @param {boolean} importedOnly nuevo estado del interruptor
 * @param {{dateFrom: string, dateTo: string}} state rango vigente
 * @param {{dateFrom: string, dateTo: string} | null} previous rango guardado al activarlo
 * @returns {{state: {dateFrom: string, dateTo: string}, previous: object | null}}
 */
export function rangeForImported(importedOnly, state, previous) {
  if (importedOnly) {
    return { previous: previous ?? { ...state }, state: { dateFrom: '', dateTo: '' } }
  }
  if (!previous) return { state: { ...state }, previous: null }
  return { state: { dateFrom: previous.dateFrom, dateTo: previous.dateTo }, previous: null }
}
