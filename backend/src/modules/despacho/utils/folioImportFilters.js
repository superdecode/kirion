/**
 * Filtro de importados y busqueda antes del LIMIT del listado.
 */
export function importFolioFilterClauses(query, firstParam) {
  const clauses = []
  const params = []
  if (String(query.imported) === '1') clauses.push('f.import_batch_id IS NOT NULL')
  const term = typeof query.referencia === 'string' ? query.referencia.trim().slice(0, 255) : ''
  if (!term) return { clauses, params }

  const n = firstParam
  const compact = term.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const compactMatch = compact
    ? `OR REGEXP_REPLACE(UPPER(sc_search.codigo_caja), '[^A-Z0-9]', '', 'g') LIKE $${n + 1}`
    : ''
  clauses.push(`(COALESCE(f.import_reference, '') ILIKE $${n} OR f.folio_numero ILIKE $${n}
    OR c.nombre ILIKE $${n} OR u.placa ILIKE $${n}
    OR EXISTS (SELECT 1 FROM dispatch_folio_orders fo_search
      WHERE fo_search.tenant_id = f.tenant_id AND fo_search.folio_id = f.id
        AND fo_search.outbound_order_no ILIKE $${n})
    OR EXISTS (SELECT 1 FROM dispatch_order_scans sc_search
      WHERE sc_search.tenant_id = f.tenant_id AND sc_search.folio_id = f.id
        AND (sc_search.codigo_caja ILIKE $${n} ${compactMatch})))`)
  params.push(`%${term}%`)
  if (compact) params.push(`%${compact}%`)
  return { clauses, params }
}
