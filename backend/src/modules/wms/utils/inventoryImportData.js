import { cellText, parseLocalDateTime, localDay } from '../../../shared/import/importCore.js'
import { normalizeScanCode } from '../../../shared/utils/codeNormalization.js'
import { instantDateInTZ } from '../../../shared/utils/dateUtils.js'

/**
 * Lecturas que necesita el plan de importacion de Inventario.
 *
 * `runQuery(sql, params)` es req.tQuery o el query de una transaccion. Cada
 * consulta filtra por tenant_id: el rol actual de la base no aplica RLS.
 */

const OPERATORS_SQL = `SELECT id, email FROM usuarios
  WHERE tenant_id = $1 AND estado = 'ACTIVO' AND lower(email) = ANY($2::text[])`

// Mismo filtro modulo_uso que GET /ubicaciones?modulo=inventario.
const UBICACIONES_SQL = `SELECT id, codigo FROM dev_ubicaciones
  WHERE tenant_id = $1 AND activo = true
    AND (modulo_uso @> ARRAY['todos'] OR modulo_uso @> ARRAY['inventario'])
  ORDER BY id`

// Como la revision de la captura: mismo dia local, codigo principal o secundario.
// to_char y no ::text: el texto de un date depende de DateStyle.
const existingCodesSql = (tz) => {
  const day = instantDateInTZ('scanned_at', tz)
  return `SELECT DISTINCT normalized_code, code2, to_char(${day}, 'YYYY-MM-DD') AS day FROM inv_scans
  WHERE tenant_id = $1 AND (normalized_code = ANY($2::text[]) OR code2 = ANY($2::text[]))
    AND ${day} = ANY($3::date[])`
}

const lower = (value) => cellText(value).toLowerCase()

const unique = (values) => [...new Set(values.filter(Boolean))]

/** Un codigo se repite solo dentro del mismo dia. */
export const dayCodeKey = (day, code) => `${day}|${code}`

// El secundario se guarda tal como llega; tambien se compara normalizado.
export const secondaryCodes = (value) => unique([cellText(value), normalizeScanCode(cellText(value))])

export async function findExistingCodes(runQuery, tenantId, { tz, codes, days }) {
  const result = await runQuery(existingCodesSql(tz), [tenantId, codes, days])
  return new Set(result.rows.flatMap((row) => unique([row.normalized_code, row.code2])
    .map((code) => dayCodeKey(row.day, code))))
}

/** Codigos y dias de los escaneos ya preparados de un registro. */
export const scanLookup = (scans, tz) => ({
  tz,
  codes: unique(scans.flatMap((scan) => [scan.normalized_code, ...secondaryCodes(scan.code2)])),
  days: unique(scans.map((scan) => localDay(scan.scanned_at, tz))),
})

function rowLookup(rows, tz) {
  const dated = rows.filter((row) => parseLocalDateTime(row.fecha_hora, tz))
  return {
    tz,
    codes: unique(dated.flatMap((row) => [
      normalizeScanCode(cellText(row.codigo)), ...secondaryCodes(row.codigo_2),
    ])),
    days: unique(dated.map((row) => cellText(row.fecha_hora).slice(0, 10))),
  }
}

/**
 * @returns {Promise<{operators: Map, ubicaciones: Map, existingCodes: Set<string>}>}
 */
export async function loadInventoryImportLookups(runQuery, tenantId, rows, tz) {
  const emails = unique(rows.map((row) => lower(row.operador)))
  // En serie: el pool es pequeno y cada consulta ocupa una conexion.
  const users = await runQuery(OPERATORS_SQL, [tenantId, emails])
  const places = await runQuery(UBICACIONES_SQL, [tenantId])
  const existingCodes = await findExistingCodes(runQuery, tenantId, rowLookup(rows, tz))
  return {
    operators: new Map(users.rows.map((user) => [lower(user.email), { id: user.id }])),
    ubicaciones: new Map(places.rows.map((place) => [lower(place.codigo), { id: place.id }])),
    existingCodes,
  }
}
