/**
 * Estado de filtros al cambiar el interruptor Importados de Tarimas. Lo importado
 * conserva su fecha original, asi que al activarlo se quita el rango de fechas para
 * verlo todo; al desactivarlo se restaura solo el rango de fechas, el preset y el
 * indicador rolling; empresa, canal o estado elegidos mientras estaba activo se conservan.
 *
 * @param {boolean} importedOnly nuevo estado del interruptor
 * @param {{filters: object, preset: string, rolling: boolean}} state rango vigente
 * @param {{filters: object, preset: string, rolling: boolean} | null} previous rango guardado al activarlo
 * @returns {{state: object, previous: object | null}} estados nuevos; no modifica los recibidos
 */
export function filtersForImported(importedOnly, state, previous) {
  if (importedOnly) {
    return {
      previous: previous ?? state,
      state: {
        filters: { ...state.filters, fecha_inicio: '', fecha_fin: '' },
        preset: '',
        rolling: false,
      },
    }
  }
  if (!previous) return { state, previous: null }
  return {
    previous: null,
    state: {
      filters: {
        ...state.filters,
        fecha_inicio: previous.filters.fecha_inicio,
        fecha_fin: previous.filters.fecha_fin,
      },
      preset: previous.preset,
      rolling: previous.rolling,
    },
  }
}
