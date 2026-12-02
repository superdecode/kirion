/**
 * Rango de fechas al cambiar el filtro Importados. El rango filtra por la fecha
 * original (completed_at), asi que al activarlo se quita para ver todo lo importado.
 *
 * @param {boolean} importedOnly nuevo estado del filtro
 * @param {{from: string, to: string, preset: string}} defaults rango por omision
 * @param {{from: string, to: string, preset: string} | null} [previous] rango vigente antes de activarlo;
 *   al desactivar se restaura en lugar del rango por omision
 * @returns {{from: string, to: string, preset: string}} vacio significa sin limite
 */
export function dateRangeForImportedFilter(importedOnly, defaults, previous = null) {
  if (importedOnly) return { from: '', to: '', preset: '' }
  return { ...(previous ?? defaults) }
}
