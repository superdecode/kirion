import { generateTarimaCodigo } from './tarimaCodigo.js'

const MAX_CODE_ATTEMPTS = 5
const SAVEPOINT = 'tarima_code'

/**
 * Inserta una tarima con codigo nuevo, reintentando si el indice unico
 * (tenant_id, codigo) choca con otra tarima creada al mismo tiempo.
 *
 * Cada intento va en un SAVEPOINT: sin el, el error 23505 aborta la transaccion
 * abierta y el reintento fallaria con "current transaction is aborted".
 *
 * @param {{query: Function}} client dentro de una transaccion abierta
 * @param {string} tenantId
 * @param {string} sql INSERT con el codigo en $1 y RETURNING
 * @param {Array} values parametros desde $2
 * @returns {Promise<object>} primera fila de RETURNING
 */
export async function insertTarimaWithCode(client, tenantId, sql, values) {
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    const codigo = await generateTarimaCodigo(client, tenantId)
    await client.query(`SAVEPOINT ${SAVEPOINT}`)
    try {
      const result = await client.query(sql, [codigo, ...values])
      await client.query(`RELEASE SAVEPOINT ${SAVEPOINT}`)
      return result.rows[0]
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`)
      if (error.code !== '23505' || attempt === MAX_CODE_ATTEMPTS - 1) throw error
    }
  }
  throw new Error('Failed to generate unique tarima code')
}
