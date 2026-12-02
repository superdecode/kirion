import { instantDateInTZ } from '../../../shared/utils/dateUtils.js'

/**
 * WHERE de GET /inventory-sessions. `s` es inv_sessions.
 */

const SCAN_TYPES = new Set(['unificado', 'clasificacion'])

function searchFilter(params, q) {
  const term = `%${String(q).trim()}%`
  return `(
          s.tarima_code ILIKE $${params.push(term)}
          OR EXISTS (
            SELECT 1 FROM usuarios u2
            WHERE u2.id = s.operator_id
              AND u2.nombre_completo ILIKE $${params.push(term)}
          )
          OR COALESCE(s.notes, '') ILIKE $${params.push(term)}
          OR COALESCE(s.import_reference, '') ILIKE $${params.push(term)}
        )`
}

export function buildInventorySessionFilters({ tenantId, query, tz }) {
  const { scan_type, date_from, date_to, q, imported } = query
  // Acumuladores locales: cada push devuelve el numero de su parametro.
  const params = [tenantId]
  const filters = ['s.tenant_id = $1', "s.status = 'saved'"]
  if (scan_type && SCAN_TYPES.has(scan_type)) filters.push(`s.scan_type = $${params.push(scan_type)}`)
  if (String(imported) === '1') filters.push('s.import_batch_id IS NOT NULL')
  if (q?.trim()) filters.push(searchFilter(params, q))
  if (date_from) filters.push(`${instantDateInTZ('s.completed_at', tz)} >= $${params.push(date_from)}`)
  if (date_to) filters.push(`${instantDateInTZ('s.completed_at', tz)} <= $${params.push(date_to)}`)
  return { where: filters.join(' AND '), params }
}
