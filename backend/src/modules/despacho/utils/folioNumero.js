/**
 * Numero de folio de Despacho `DSP-AAAAMMDD-NN`, con el consecutivo del dia por tenant.
 * Lo usan la captura y el importador, para que ambos numeren igual.
 *
 * El primer intento es exactamente la formula de la captura (cuenta los folios del dia
 * y suma uno). Si el indice unico (tenant_id, folio_numero) choca con otro folio creado
 * al mismo tiempo, los intentos siguientes parten del numero mas alto en uso.
 */

const MAX_NUMBER_ATTEMPTS = 5
const SAVEPOINT = 'folio_numero'

const COUNT_SQL = `SELECT COUNT(*) FROM dispatch_folios
     WHERE tenant_id = $1 AND folio_numero LIKE $2`

const MAX_SQL = `SELECT COALESCE(MAX(CAST(SPLIT_PART(folio_numero, '-', 3) AS INTEGER)), 0) AS max_seq
     FROM dispatch_folios
     WHERE tenant_id = $1 AND folio_numero LIKE $2 AND SPLIT_PART(folio_numero, '-', 3) ~ '^[0-9]+$'`

function dayStamp(tz, now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now).replace(/-/g, '')
}

/**
 * @param {(sql: string, params: unknown[]) => Promise<{rows: object[]}>} runQuery
 * @param {{tenantId: string, tz: string, now?: Date, attempt?: number}} args
 * @returns {Promise<string>}
 */
export async function nextFolioNumero(runQuery, { tenantId, tz, now = new Date(), attempt = 0 }) {
  const prefix = `DSP-${dayStamp(tz, now)}-`
  const params = [tenantId, `${prefix}%`]
  const last = attempt === 0
    ? parseInt((await runQuery(COUNT_SQL, params)).rows[0].count, 10)
    : parseInt((await runQuery(MAX_SQL, params)).rows[0].max_seq, 10)
  return `${prefix}${String(last + 1).padStart(2, '0')}`
}

/**
 * Inserta un folio con numero nuevo, reintentando bajo SAVEPOINT: sin el, el error
 * 23505 aborta la transaccion abierta y el reintento fallaria con
 * "current transaction is aborted".
 *
 * @param {{query: Function}} client dentro de una transaccion abierta
 * @param {{tenantId: string, tz: string, now?: Date, sql: string, values: unknown[]}} args
 *   sql lleva el numero en $1 y RETURNING; values son los parametros desde $2
 * @returns {Promise<object>} primera fila de RETURNING
 */
export async function insertFolioWithNumero(client, { tenantId, tz, now, sql, values }) {
  const run = (text, params) => client.query(text, params)
  for (let attempt = 0; attempt < MAX_NUMBER_ATTEMPTS; attempt += 1) {
    const numero = await nextFolioNumero(run, { tenantId, tz, now, attempt })
    await client.query(`SAVEPOINT ${SAVEPOINT}`)
    try {
      const result = await client.query(sql, [numero, ...values])
      await client.query(`RELEASE SAVEPOINT ${SAVEPOINT}`)
      return result.rows[0]
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`)
      await client.query(`RELEASE SAVEPOINT ${SAVEPOINT}`)
      if (error.code !== '23505' || attempt === MAX_NUMBER_ATTEMPTS - 1) throw error
    }
  }
  throw new Error('Failed to generate unique folio number')
}
