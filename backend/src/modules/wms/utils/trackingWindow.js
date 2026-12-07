// Ventana opcional para GET /wmshub/order-tracking: el listado completo crece sin limite
// (decenas de miles de filas) y cada llamada es egress de la base. Sin `days` devuelve todo,
// como antes; con `days` solo lo que tuvo actividad en esos dias, mas la orden pedida en `include`.

const MAX_DAYS = 3650
const MAX_INCLUDE = 100

export function parseTrackingWindow(query = {}) {
  const parsed = parseInt(query.days, 10)
  const days = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, MAX_DAYS) : null
  const include = String(query.include ?? '').trim().slice(0, MAX_INCLUDE)
  return { days, include: include || null }
}

/** @returns {{ sql: string, params: unknown[] }} fragment to append after the tenant filter */
export function buildTrackingWindowClause({ days, include }, nextParam = 2) {
  if (!days) return { sql: '', params: [] }
  const params = [days]
  let sql = ` AND (COALESCE(ot.updated_at, stats.last_session_at, stats.first_session_at) >= now() - make_interval(days => $${nextParam}::int)`
  if (include) {
    params.push(include)
    sql += ` OR COALESCE(ot.outbound_order_no, stats.outbound_order_no) = $${nextParam + 1}`
  }
  return { sql: `${sql})`, params }
}
