/**
 * SQL y consultas de ordenes de folio compartidas por la captura (folios.routes.js)
 * y el importador. Extraidas sin cambiar su texto ni su resultado.
 */

// Sentinel outbound_order_no de las cajas forzadas en por_destino sin orden ni destino.
export const UNASSIGNED_ORDER_NO = 'SIN-ORDEN'

/**
 * Ordenes canceladas (estado 'devolucion', con cualquier folio_id) o que pertenecen a
 * otro folio no cancelado no pueden entrar a un folio distinto. excludeFolioId deja que
 * un folio revise sus propias ordenes sin marcarse a si mismo.
 *
 * @param {(sql: string, params: unknown[]) => Promise<{rows: object[]}>} queryFn
 */
export async function findOrderConflicts(queryFn, tenantId, orderNos, excludeFolioId = null) {
  if (!orderNos || orderNos.length === 0) return []
  const res = await queryFn(
    `SELECT DISTINCT ON (fo.outbound_order_no)
            fo.outbound_order_no,
            CASE WHEN fo.estado = 'devolucion' THEN 'cancelled' ELSE 'folio' END AS reason,
            f.folio_numero
     FROM dispatch_folio_orders fo
     LEFT JOIN dispatch_folios f ON f.id = fo.folio_id AND f.tenant_id = fo.tenant_id
     WHERE fo.tenant_id = $1
       AND fo.outbound_order_no = ANY($2::text[])
       AND (
         fo.estado = 'devolucion'
         OR (
           fo.folio_id IS NOT NULL
           AND ($3::uuid IS NULL OR fo.folio_id != $3)
           AND f.estado NOT IN ('cancelado')
           AND f.deleted_at IS NULL
         )
       )
     ORDER BY fo.outbound_order_no, (fo.estado = 'devolucion') DESC, fo.created_at DESC`,
    [tenantId, orderNos, excludeFolioId]
  )
  return res.rows
}

// Recalcula bultos y estado de UNA orden (captura: $1 = orden, $2 = tenant).
export const ORDER_PROGRESS_BY_ID_SQL = `WITH target AS (
       SELECT id, folio_id, outbound_order_no
       FROM dispatch_folio_orders
       WHERE id = $1 AND tenant_id = $2
     ),
     counts AS (
       SELECT COUNT(*)::int AS scanned
       FROM dispatch_order_scans s
       JOIN target t ON true
       WHERE s.tenant_id = $2
         AND NOT s.es_sku
         AND (
           s.folio_order_id = t.id
           OR (
             s.folio_id = t.folio_id
             AND s.matched_order_no = t.outbound_order_no
           )
         )
     )
     UPDATE dispatch_folio_orders o
     SET bultos = counts.scanned,
         estado = CASE
           WHEN o.estado IN ('entregado', 'devolucion') THEN o.estado
           WHEN COALESCE(o.bultos_esperados, 0) > 0 AND counts.scanned >= o.bultos_esperados THEN 'cargado'
           ELSE 'pendiente'
         END
     FROM counts
     WHERE o.id = $1 AND o.tenant_id = $2`

// La misma regla para todas las ordenes de un folio en una sola sentencia ($1 = folio, $2 = tenant).
export const FOLIO_ORDERS_PROGRESS_SQL = `WITH counts AS (
       SELECT o.id, COUNT(s.id)::int AS scanned
       FROM dispatch_folio_orders o
       LEFT JOIN dispatch_order_scans s
         ON s.tenant_id = o.tenant_id
        AND s.folio_id = o.folio_id
        AND NOT s.es_sku
        AND (s.folio_order_id = o.id OR s.matched_order_no = o.outbound_order_no)
       WHERE o.folio_id = $1 AND o.tenant_id = $2
       GROUP BY o.id
     )
     UPDATE dispatch_folio_orders o
     SET bultos = counts.scanned,
         estado = CASE
           WHEN o.estado IN ('entregado', 'devolucion') THEN o.estado
           WHEN COALESCE(o.bultos_esperados, 0) > 0 AND counts.scanned >= o.bultos_esperados THEN 'cargado'
           ELSE 'pendiente'
         END
     FROM counts
     WHERE o.id = counts.id AND o.tenant_id = $2`

// Limite mensual del plan (captura y importador cuentan igual).
export const DESPACHO_LIMIT_FIELD = 'despacho_limit'
export const DESPACHO_MONTH_COUNT_SQL = `SELECT COUNT(*) AS count FROM dispatch_folios WHERE tenant_id = $1 AND deleted_at IS NULL AND created_at >= date_trunc('month', now())`
