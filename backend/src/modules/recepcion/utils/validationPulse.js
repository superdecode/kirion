// Cheap "did anything change" probe for the Recepcion validation screen.
//
// The screen used to re-download every line (up to 50 000) and every scan event of the
// order every 15-20 s per device. This answers with a count and a digest per list
// instead (a few bytes); the client downloads a list again only when its digest moves.
//
// It deliberately leaves out the viewer's own work: own scans already update the screen
// immediately, and counting them would make an active scanner re-download the lists
// every cycle, defeating the point. The lines digest has three parts:
//   1. lines validated by someone else (whole row text, any column);
//   2. what validating never touches: line content, notes, and states other than
//      validada/pendiente (e.g. faltante), plus the line count (imports, deletions);
//   3. the order's estado and validation_config (closing, mode changes). The order's
//      counters are left out: they move on every own scan.
// Events: rows with resultado 'correcto' (what the screen loads) scanned by someone else.
// Not visible this way: another device editing the viewer's OWN rows (or the same login
// used on two devices). The client's periodic safety refresh covers that.

export const VALIDATION_PULSE_SQL = `
  WITH l AS (
    SELECT count(*)::int AS n,
           COALESCE(sum(hashtextextended(x::text, 0))
             FILTER (WHERE x.validated_by IS NOT NULL AND x.validated_by <> $3::int), 0)::text AS d_others,
           COALESCE(sum(hashtextextended(concat_ws('|',
             x.id, x.box_type, x.custom_box_barcode, x.sku, x.qty_per_box, x.notas,
             x.length_oms, x.width_oms, x.height_oms, x.dimension_unit, x.weight_oms, x.weight_unit,
             CASE WHEN x.estado_validacion IN ('validada', 'pendiente') THEN NULL ELSE x.estado_validacion END
           ), 0)), 0)::text AS d_struct
    FROM inbound_lines x
    WHERE x.tenant_id = $1
      AND x.order_id = $2
  ),
  o AS (
    SELECT hashtextextended(concat_ws('|', x.estado, x.validation_config::text), 0)::text AS d
    FROM inbound_orders x
    WHERE x.tenant_id = $1
      AND x.id = $2
  ),
  e AS (
    SELECT count(*)::int AS n,
           COALESCE(sum(hashtextextended(x::text, 0)), 0)::text AS d
    FROM inbound_scan_events x
    WHERE x.tenant_id = $1
      AND x.order_id = $2
      AND x.resultado = 'correcto'
      AND x.scanned_by IS DISTINCT FROM $3::int
  )
  SELECT l.n AS lines_n,
         l.d_others || ':' || l.d_struct || ':' || COALESCE((SELECT d FROM o), '0') AS lines_digest,
         e.n AS events_n,
         e.d AS events_digest
  FROM l, e`

export async function readValidationPulse(tQuery, { tenantId, orderId, userId }) {
  const result = await tQuery(VALIDATION_PULSE_SQL, [tenantId, orderId, userId])
  const row = result.rows[0] || {}
  return {
    lines: { n: Number(row.lines_n || 0), digest: String(row.lines_digest ?? '0') },
    events: { n: Number(row.events_n || 0), digest: String(row.events_digest ?? '0') },
  }
}
