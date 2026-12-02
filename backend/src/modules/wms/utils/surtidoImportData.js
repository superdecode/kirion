import { cellText } from '../../../shared/import/importCore.js'
import { normalizeExpectedBoxes } from './pickBoxes.js'
import { SURTIDO_COUNT_QUERY } from './surtidoLimits.js'

const SESSION_FIELDS = 'id, outbound_order_no, status, total_expected, total_scanned, expected_boxes, notes'
const SESSION_ORDER = "updated_at DESC NULLS LAST, id DESC"

export function sessionState(session, counts = []) {
  return {
    id: session.id,
    status: session.status,
    totalExpected: Number(session.total_expected) || 0,
    totalScanned: Number(session.total_scanned) || 0,
    expectedBoxes: normalizeExpectedBoxes(session.expected_boxes),
    okCounts: new Map(counts.map((row) => [row.box_key, Number(row.n)])),
  }
}

export async function readBoxCounts(query, tenantId, sessionIds) {
  if (!sessionIds.length) return []
  const { rows } = await query(
    `SELECT session_id,
       REGEXP_REPLACE(UPPER(COALESCE(NULLIF(matched_box_type, ''), NULLIF(normalized_code, ''), scanned_code)), '[^A-Z0-9]', '', 'g') AS box_key,
       SUM(COALESCE(quantity, 1)) AS n
     FROM pick_events WHERE tenant_id = $1 AND session_id = ANY($2::uuid[]) AND scan_result = 'ok'
     GROUP BY session_id, box_key`, [tenantId, sessionIds],
  )
  return rows
}

export async function lockOrderSession(client, tenantId, orderNo) {
  const { rows } = await client.query(
    `SELECT ${SESSION_FIELDS} FROM pick_sessions
     WHERE tenant_id = $1 AND outbound_order_no = $2
     ORDER BY ${SESSION_ORDER} LIMIT 1 FOR UPDATE`, [tenantId, orderNo],
  )
  return rows[0]
}

export async function loadSurtidoImportLookups(query, tenantId, rows) {
  const orderNos = [...new Set(rows.map((row) => cellText(row.orden_salida)).filter(Boolean))]
  const emails = [...new Set(rows.map((row) => cellText(row.operador).toLowerCase()).filter(Boolean))]
  const [users, sessions, tracking, plans] = await Promise.all([
    query(`SELECT id, email, nombre_completo FROM usuarios
           WHERE tenant_id = $1 AND estado = 'ACTIVO' AND LOWER(email) = ANY($2::text[])`, [tenantId, emails]),
    query(`SELECT DISTINCT ON (outbound_order_no) ${SESSION_FIELDS} FROM pick_sessions
           WHERE tenant_id = $1 AND outbound_order_no = ANY($2::text[])
           ORDER BY outbound_order_no, ${SESSION_ORDER}`, [tenantId, orderNos]),
    query('SELECT outbound_order_no, status FROM pick_order_tracking WHERE tenant_id = $1 AND outbound_order_no = ANY($2::text[])', [tenantId, orderNos]),
    query('SELECT p.surtido_limit FROM tenants t LEFT JOIN plans p ON p.id = t.current_plan_id WHERE t.id = $1', [tenantId]),
  ])
  const limit = plans.rows[0]?.surtido_limit ?? null
  const [counts, usage] = await Promise.all([
    readBoxCounts(query, tenantId, sessions.rows.map((row) => row.id)),
    limit == null ? null : query(SURTIDO_COUNT_QUERY, [tenantId]),
  ])
  const bySession = new Map()
  for (const count of counts) {
    if (!bySession.has(count.session_id)) bySession.set(count.session_id, [])
    bySession.get(count.session_id).push(count)
  }
  return {
    operators: new Map(users.rows.map((user) => [user.email.toLowerCase(), { id: user.id, name: user.nombre_completo, email: user.email }])),
    sessions: new Map(sessions.rows.map((session) => [session.outbound_order_no, sessionState(session, bySession.get(session.id))])),
    tracking: new Map(tracking.rows.map((order) => [order.outbound_order_no, order.status])),
    planUsage: { limit, used: Number(usage?.rows[0]?.count ?? 0) },
  }
}
