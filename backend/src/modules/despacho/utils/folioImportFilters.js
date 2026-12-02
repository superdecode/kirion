/**
 * Filtros del listado de folios para lo importado. `f` es dispatch_folios.
 *
 * @param {{imported?: unknown, referencia?: unknown}} query
 * @param {number} firstParam numero del primer parametro libre ($n)
 * @returns {{clauses: string[], params: string[]}}
 */
export function importFolioFilterClauses(query, firstParam) {
  const clauses = []
  const params = []
  if (String(query.imported) === '1') clauses.push('f.import_batch_id IS NOT NULL')
  const term = typeof query.referencia === 'string' ? query.referencia.trim().slice(0, 255) : ''
  if (term) {
    clauses.push(`COALESCE(f.import_reference, '') ILIKE $${firstParam + params.length}`)
    params.push(`%${term}%`)
  }
  return { clauses, params }
}
