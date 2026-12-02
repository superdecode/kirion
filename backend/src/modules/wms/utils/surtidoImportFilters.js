import { instantDateInTZ } from '../../../shared/utils/dateUtils.js'

/**
 * Filtros del listado de sesiones de Surtido para lo importado. `s` es pick_sessions.
 * Una sesion cuenta como importada si la creo la importacion o si solo recibio
 * eventos importados (orden que ya tenia sesion).
 *
 * @param {{imported?: unknown}} query
 * @returns {string[]} condiciones sin parametros
 */
export const importedSessionExpression = `(s.import_batch_id IS NOT NULL OR EXISTS (
  SELECT 1 FROM pick_events pe_imp
  WHERE pe_imp.session_id = s.id AND pe_imp.tenant_id = s.tenant_id AND pe_imp.import_batch_id IS NOT NULL
))`

export function importSessionFilterClauses(query) {
  return String(query?.imported) === '1' ? [importedSessionExpression] : []
}

export function importSessionDateClause({ fecha_inicio, fecha_fin }, tz, firstParam) {
  const bounds = [[fecha_inicio, '>='], [fecha_fin, '<=']].filter(([date]) => date)
  const params = bounds.map(([date]) => date)
  if (!bounds.length) return { clause: null, params }
  const match = (col) => bounds.map(([, op], i) => `${instantDateInTZ(col, tz)} ${op} $${firstParam + i}`).join(' AND ')
  const clause = `((${match('s.started_at')}) OR EXISTS (
    SELECT 1 FROM pick_events pe_dates WHERE pe_dates.session_id = s.id
      AND pe_dates.tenant_id = s.tenant_id AND pe_dates.import_batch_id IS NOT NULL
      AND ${match('pe_dates.scanned_at')}
  ))`
  return { clause, params }
}
