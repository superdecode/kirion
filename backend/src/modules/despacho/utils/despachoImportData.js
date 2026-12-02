import { cellText } from '../../../shared/import/importCore.js'
import { normalizeScanCode } from '../../../shared/utils/codeNormalization.js'
import { findOrderConflicts, DESPACHO_MONTH_COUNT_SQL, UNASSIGNED_ORDER_NO } from './folioOrders.js'

/**
 * Lecturas que necesita la importacion de Despacho.
 *
 * `runQuery(sql, params)` es req.tQuery o el query de una transaccion. Cada consulta
 * filtra por tenant_id: el rol actual de la base no aplica RLS.
 */

const OPERATORS_SQL = `SELECT id, email, nombre_completo FROM usuarios
  WHERE tenant_id = $1 AND estado = 'ACTIVO' AND lower(email) = ANY($2::text[])`

const CONDUCTORES_SQL = `SELECT id, nombre FROM dispatch_conductores WHERE tenant_id = $1 AND activo = true`

// El campo que identifica a la unidad en el catalogo es la placa (se guarda en mayusculas).
const UNIDADES_SQL = `SELECT id, placa FROM dispatch_unidades WHERE tenant_id = $1 AND activo = true`

// Mismas reglas que POST /:id/scans: folios no cancelados ni eliminados, cajas que no son SKU.
// La orden sale del escaneo (por_destino) o de su orden de folio (por_orden).
const EXISTING_SCANS_SQL = `SELECT s.codigo_caja, s.validated_at, f.folio_numero,
         COALESCE(s.matched_order_no, fo.outbound_order_no) AS order_no
  FROM dispatch_order_scans s
  LEFT JOIN dispatch_folio_orders fo ON fo.id = s.folio_order_id AND fo.tenant_id = s.tenant_id
  JOIN dispatch_folios f ON f.id = COALESCE(s.folio_id, fo.folio_id)
  WHERE s.tenant_id = $1 AND s.codigo_caja = ANY($2::text[]) AND NOT s.es_sku
    AND f.tenant_id = $1 AND f.estado != 'cancelado' AND f.deleted_at IS NULL`

// Igual que la captura al crear un folio: el conteo del mes solo se hace si el plan tiene limite.
const PLAN_LIMIT_SQL = `SELECT p.despacho_limit FROM tenants t
  LEFT JOIN plans p ON t.current_plan_id = p.id
  WHERE t.id = $1`

const unique = (values) => [...new Set(values.filter(Boolean))]
const key = (value) => cellText(value).toLowerCase()

export async function findPlanUsage(runQuery, tenantId) {
  const limit = (await runQuery(PLAN_LIMIT_SQL, [tenantId])).rows[0]?.despacho_limit ?? null
  if (limit === null) return { limit: null, used: 0 }
  const usage = await runQuery(DESPACHO_MONTH_COUNT_SQL, [tenantId])
  return { limit, used: parseInt(usage.rows[0]?.count ?? 0, 10) }
}

/** @returns {Promise<Map<string, {validatedAt: Date, folioNumero: string, orderNo: string | null}[]>>} por codigo */
export async function findExistingScans(runQuery, tenantId, codes) {
  if (codes.length === 0) return new Map()
  const result = await runQuery(EXISTING_SCANS_SQL, [tenantId, codes])
  const byCode = new Map()
  for (const row of result.rows) {
    const entry = { validatedAt: row.validated_at, folioNumero: row.folio_numero, orderNo: row.order_no ?? null }
    byCode.set(row.codigo_caja, [...(byCode.get(row.codigo_caja) || []), entry])
  }
  return byCode
}

/** @returns {Promise<Map<string, 'cancelled' | 'folio'>>} por numero de orden */
export async function findOrderConflictMap(runQuery, tenantId, orderNos) {
  const conflicts = await findOrderConflicts(runQuery, tenantId, orderNos)
  return new Map(conflicts.map((row) => [row.outbound_order_no, row.reason]))
}

function byName(rows, field) {
  const map = new Map()
  for (const row of rows) {
    const name = key(row[field])
    map.set(name, [...(map.get(name) || []), { id: row.id, name: row[field] }])
  }
  return map
}

export const importedOrderNos = (rows) => unique(rows.map((row) => cellText(row.orden_salida)))
  .filter((orderNo) => orderNo.toUpperCase() !== UNASSIGNED_ORDER_NO)

/**
 * @returns {Promise<{operators: Map, conductores: Map, unidades: Map, orderConflicts: Map,
 *   existingScans: Map, planUsage: {limit: number | null, used: number}}>}
 */
export async function loadDespachoImportLookups(runQuery, tenantId, rows) {
  const emails = unique(rows.map((row) => key(row.operador)))
  const codes = unique(rows.map((row) => normalizeScanCode(cellText(row.codigo_caja))))
  // En serie: el pool es pequeno y cada consulta ocupa una conexion.
  const users = await runQuery(OPERATORS_SQL, [tenantId, emails])
  const conductores = await runQuery(CONDUCTORES_SQL, [tenantId])
  const unidades = await runQuery(UNIDADES_SQL, [tenantId])
  const orderConflicts = await findOrderConflictMap(runQuery, tenantId, importedOrderNos(rows))
  const existingScans = await findExistingScans(runQuery, tenantId, codes)
  const planUsage = await findPlanUsage(runQuery, tenantId)
  return {
    operators: new Map(users.rows.map((user) => [key(user.email), { id: user.id, name: user.nombre_completo }])),
    conductores: byName(conductores.rows, 'nombre'),
    unidades: byName(unidades.rows, 'placa'),
    orderConflicts,
    existingScans,
    planUsage,
  }
}

export async function findInactiveImportActors(run, tenantId, record, scans) {
  const operatorIds = [...new Set(scans.map(({ scan }) => scan.operatorId))]
  const conductores = await run(
    'SELECT id FROM dispatch_conductores WHERE tenant_id = $1 AND id = $2 AND activo = true FOR SHARE',
    [tenantId, record.conductorId],
  )
  const unidades = await run(
    'SELECT id FROM dispatch_unidades WHERE tenant_id = $1 AND id = $2 AND activo = true FOR SHARE',
    [tenantId, record.unidadId],
  )
  const operators = await run(
    "SELECT id FROM usuarios WHERE tenant_id = $1 AND id = ANY($2::int[]) AND estado = 'ACTIVO' FOR SHARE",
    [tenantId, operatorIds],
  )
  const active = new Set(operators.rows.map((operator) => operator.id))
  return scans.flatMap(({ scan }) => [
    ...(!conductores.rows.length ? [{ row: scan.row, field: 'conductor', code: 'UNKNOWN_CONDUCTOR' }] : []),
    ...(!unidades.rows.length ? [{ row: scan.row, field: 'unidad', code: 'UNKNOWN_UNIDAD' }] : []),
    ...(!active.has(scan.operatorId) ? [{ row: scan.row, field: 'operador', code: 'UNKNOWN_OPERATOR' }] : []),
  ])
}
