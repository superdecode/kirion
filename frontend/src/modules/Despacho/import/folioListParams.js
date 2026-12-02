/**
 * Parametros de GET /despacho/folios segun la vista. Sin Importados la lista es la
 * normal (sin parametros). Con Importados se pide solo lo importado y el texto de
 * busqueda viaja como `referencia` (el servidor busca en referencia, numero de folio,
 * conductor y unidad), asi se alcanzan los folios mas alla de los 500 mas recientes.
 *
 * @param {{importedOnly?: boolean, search?: string}} [view]
 * @returns {{imported?: 1, referencia?: string}}
 */
export function buildFolioListParams({ importedOnly = false, search = '' } = {}) {
  if (!importedOnly) return {}
  const term = String(search ?? '').trim().slice(0, 255)
  return term ? { imported: 1, referencia: term } : { imported: 1 }
}
