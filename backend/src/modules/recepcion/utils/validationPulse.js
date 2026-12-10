// Cheap "did anything change" probe for the Recepcion validation screen.
//
// The screen used to re-download every line (up to 50 000) and every scan event of the
// order every 15-20 s per device. This answers with a count and a digest per list
// instead (a few bytes); the client downloads a list again only when its digest moves.
//
// The digest hashes the whole row text, so any column that changes is noticed without
// naming columns (these tables have no updated_at). It deliberately leaves out the
// viewer's own work: own scans already update the screen immediately, and counting them
// would make an active scanner re-download the lists every cycle, defeating the point.
// Lines count only once validated by someone else (an own validation moves a line out
// of "unvalidated" and must not register). Changes the viewer cannot see this way
// (someone editing the viewer's own rows) are covered by the client's periodic refresh.

export const VALIDATION_PULSE_SQL = `
  WITH l AS (
    SELECT count(*)::int AS n,
           COALESCE(sum(hashtextextended(x::text, 0)), 0)::text AS d
    FROM inbound_lines x
    WHERE x.tenant_id = $1
      AND x.order_id = $2
      AND x.validated_by IS NOT NULL
      AND x.validated_by <> $3::int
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
  SELECT l.n AS lines_n, l.d AS lines_digest, e.n AS events_n, e.d AS events_digest
  FROM l, e`

export async function readValidationPulse(tQuery, { tenantId, orderId, userId }) {
  const result = await tQuery(VALIDATION_PULSE_SQL, [tenantId, orderId, userId])
  const row = result.rows[0] || {}
  return {
    lines: { n: Number(row.lines_n || 0), digest: String(row.lines_digest ?? '0') },
    events: { n: Number(row.events_n || 0), digest: String(row.events_digest ?? '0') },
  }
}
