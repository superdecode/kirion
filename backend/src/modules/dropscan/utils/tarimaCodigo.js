import { getTodayMX } from '../../../shared/utils/dateUtils.js'

/**
 * Codigo de tarima `TAR-AAAAMMDD-NNN`, con el consecutivo del dia por tenant.
 * Lo usan la captura y el importador, para que ambos numeren igual.
 *
 * Corre dentro de una transaccion ya abierta: el SELECT y el INSERT posterior
 * deben ir juntos; quien inserta reintenta si el indice unico (tenant_id, codigo)
 * choca con otra tarima creada al mismo tiempo.
 *
 * @param {{query: Function}} client
 * @param {string} tenantId
 * @returns {Promise<string>}
 */
export async function generateTarimaCodigo(client, tenantId) {
  const today = getTodayMX().replace(/-/g, '')
  const prefix = `TAR-${today}-`
  const maxRes = await client.query(
    `SELECT MAX(CAST(SPLIT_PART(codigo, '-', 3) AS INTEGER)) AS max_seq
     FROM tarimas WHERE codigo LIKE $1 AND tenant_id = $2`,
    [`${prefix}%`, tenantId]
  )
  const next = (maxRes.rows[0].max_seq || 0) + 1
  return `${prefix}${String(next).padStart(3, '0')}`
}
