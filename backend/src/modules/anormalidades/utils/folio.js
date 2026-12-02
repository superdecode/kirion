/**
 * Folio de anormalidades: INC-AAAAMMDD-NNNN.
 *
 * El dia sale de la base de datos en hora de Ciudad de Mexico y el numero es el mayor
 * folio de ese dia mas uno. Antes el dia salia del reloj del servidor (UTC) y el numero
 * de contar filas del dia mexicano: desde las 18:00 de Mexico los dos dias no coincidian
 * y se repetia siempre el mismo folio (anormalidades_tenant_id_folio_key).
 */

const MAX_ATTEMPTS = 3
const UNIQUE_VIOLATION = '23505'

const NEXT_FOLIO_SQL = `SELECT d.day,
       COALESCE(MAX(NULLIF(substring(a.folio from '([0-9]+)$'), '')::int), 0) + 1 AS seq
  FROM (SELECT to_char(now() AT TIME ZONE 'America/Mexico_City', 'YYYYMMDD') AS day) d
  LEFT JOIN anormalidades a
    ON a.tenant_id = $1 AND a.folio LIKE 'INC-' || d.day || '-%'
 GROUP BY d.day`

/**
 * @param {(sql: string, params?: unknown[]) => Promise<{rows: any[]}>} tQuery
 * @param {string} tenantId
 * @returns {Promise<string>}
 */
export async function nextAnormalidadFolio(tQuery, tenantId) {
  const { rows } = await tQuery(NEXT_FOLIO_SQL, [tenantId])
  const { day, seq } = rows[0]
  return `INC-${day}-${String(seq).padStart(4, '0')}`
}

/**
 * Inserta con un folio nuevo y reintenta si dos peticiones eligen el mismo.
 * Con `savepoint` (dentro de una transaccion) el error no aborta la transaccion.
 *
 * @param {(sql: string, params?: unknown[]) => Promise<{rows: any[]}>} tQuery
 * @param {string} tenantId
 * @param {(folio: string) => {sql: string, params: unknown[]}} build devuelve el INSERT ... RETURNING id
 * @param {{savepoint?: boolean}} [options]
 * @returns {Promise<string>} id insertado
 */
export async function insertWithFolio(tQuery, tenantId, build, { savepoint = false } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const folio = await nextAnormalidadFolio(tQuery, tenantId)
    const { sql, params } = build(folio)
    if (savepoint) await tQuery('SAVEPOINT anormalidad_folio')
    try {
      const result = await tQuery(sql, params)
      if (savepoint) await tQuery('RELEASE SAVEPOINT anormalidad_folio')
      return result.rows[0].id
    } catch (error) {
      if (savepoint) await tQuery('ROLLBACK TO SAVEPOINT anormalidad_folio')
      if (error?.code !== UNIQUE_VIOLATION || attempt >= MAX_ATTEMPTS) throw error
    }
  }
}
