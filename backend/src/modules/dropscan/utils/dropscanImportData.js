import { cellText } from '../../../shared/import/importCore.js'
import { guiaCode, MAX_GUIA_CODE_LENGTH } from './dropscanImportPlan.js'

/**
 * Lecturas que necesita la importacion de DropScan.
 *
 * `runQuery(sql, params)` es req.tQuery o el query de una transaccion. Cada
 * consulta filtra por tenant_id: el rol actual de la base no aplica RLS.
 */

export const MAX_GUIAS_PER_TARIMA = 100 // CHECK de tarimas.cantidad_guias y guias.posicion
const DEFAULT_GUIAS_PER_TARIMA = 100

const OPERATORS_SQL = `SELECT id, email, nombre_completo FROM usuarios
  WHERE tenant_id = $1 AND estado = 'ACTIVO' AND lower(email) = ANY($2::text[])`

const CONFIG_SQL = `SELECT id, tipo, nombre FROM configuraciones
  WHERE tenant_id = $1 AND modulo = 'dropscan' AND tipo IN ('empresa', 'canal') AND activo = true
  ORDER BY id`

// Mismo origen que la captura (scan.routes.js).
const PARAMETROS_SQL = `SELECT config_json FROM configuraciones
  WHERE modulo = 'dropscan' AND tipo = 'parametros' AND codigo = 'default' AND tenant_id = $1 LIMIT 1`

// La captura rechaza una guia que ya esta en cualquier otra tarima del tenant.
const REGISTERED_SQL = `SELECT DISTINCT codigo_guia FROM guias
  WHERE tenant_id = $1 AND codigo_guia = ANY($2::text[])`

// Igual que la captura al abrir sesion (y GET /guide-usage): el conteo del mes
// solo se hace si el plan tiene limite.
const PLAN_LIMIT_SQL = `SELECT p.guide_limit FROM tenants t
  LEFT JOIN plans p ON t.current_plan_id = p.id
  WHERE t.id = $1`

const MONTH_USAGE_SQL = `SELECT COUNT(*) AS count FROM guias
  WHERE tenant_id = $1 AND DATE_TRUNC('month', created_at) = DATE_TRUNC('month', CURRENT_DATE)`

const lower = (value) => cellText(value).toLowerCase()
const unique = (values) => [...new Set(values.filter(Boolean))]

/** Como la captura (`parseInt || 100`), pero sin pasar de lo que admiten los CHECK. */
export function guiasPerTarima(configJson) {
  const configured = parseInt(configJson?.guias_por_tarima, 10) || DEFAULT_GUIAS_PER_TARIMA
  return Math.min(Math.max(configured, 1), MAX_GUIAS_PER_TARIMA)
}

export async function findRegisteredCodes(runQuery, tenantId, codes) {
  if (codes.length === 0) return new Set()
  const result = await runQuery(REGISTERED_SQL, [tenantId, codes])
  return new Set(result.rows.map((row) => row.codigo_guia))
}

export async function findPlanUsage(runQuery, tenantId) {
  const limit = (await runQuery(PLAN_LIMIT_SQL, [tenantId])).rows[0]?.guide_limit ?? null
  if (limit === null) return { limit: null, used: 0 }
  const usage = await runQuery(MONTH_USAGE_SQL, [tenantId])
  return { limit, used: parseInt(usage.rows[0]?.count ?? 0, 10) }
}

function byName(rows, tipo) {
  const map = new Map()
  for (const row of rows.filter((item) => item.tipo === tipo)) {
    const key = lower(row.nombre)
    map.set(key, [...(map.get(key) || []), { id: row.id, name: row.nombre }])
  }
  return map
}

/**
 * @returns {Promise<{operators: Map, empresas: Map, canales: Map, existingCodes: Set<string>,
 *   guiasPerTarima: number, planUsage: {limit: number | null, used: number}}>}
 */
export async function loadDropscanImportLookups(runQuery, tenantId, rows) {
  const emails = unique(rows.map((row) => lower(row.operador)))
  const codes = unique(rows.map((row) => guiaCode(row.codigo_guia)).filter((code) => code.length <= MAX_GUIA_CODE_LENGTH))
  // En serie: el pool es pequeno y cada consulta ocupa una conexion.
  const users = await runQuery(OPERATORS_SQL, [tenantId, emails])
  const config = await runQuery(CONFIG_SQL, [tenantId])
  const parametros = await runQuery(PARAMETROS_SQL, [tenantId])
  const existingCodes = await findRegisteredCodes(runQuery, tenantId, codes)
  const planUsage = await findPlanUsage(runQuery, tenantId)
  return {
    operators: new Map(users.rows.map((user) => [lower(user.email), { id: user.id, name: user.nombre_completo }])),
    empresas: byName(config.rows, 'empresa'),
    canales: byName(config.rows, 'canal'),
    existingCodes,
    guiasPerTarima: guiasPerTarima(parametros.rows[0]?.config_json),
    planUsage,
  }
}
