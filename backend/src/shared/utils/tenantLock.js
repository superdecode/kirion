import crypto from 'crypto'

/**
 * Clave bigint (texto) para pg_advisory_xact_lock, estable por tenant y sufijo.
 *
 * @param {string} tenantId
 * @param {string} [suffix]
 * @returns {string}
 */
export function tenantLockKey(tenantId, suffix = '') {
  const buf = crypto.createHash('sha256').update(`${tenantId}:${suffix}`).digest()
  const val = buf.readBigUInt64BE(0) & BigInt('0x7FFFFFFFFFFFFFFF')
  return val.toString()
}
