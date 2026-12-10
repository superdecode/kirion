// Cheap "did anything change" probe for the scans of one dispatch folio.
//
// ValidarPorDestino re-downloaded every scan of the folio every 30 s per device. This
// answers with a count and a digest; the client downloads the list again only when the
// digest moves. The digest hashes the whole row text (the table has no updated_at) and
// leaves out the viewer's own scans, which already update the screen immediately.
// Changes the viewer cannot see this way (someone moving the viewer's own scans to
// another tarima) are covered by the client's periodic refresh.

export const FOLIO_SCANS_PULSE_SQL = `
  SELECT count(*)::int AS n,
         COALESCE(sum(hashtextextended(x::text, 0)), 0)::text AS digest
  FROM dispatch_order_scans x
  WHERE x.tenant_id = $1
    AND x.folio_id = $2
    AND x.validated_by IS DISTINCT FROM $3::int`

export async function readFolioScansPulse(tQuery, { tenantId, folioId, userId }) {
  const result = await tQuery(FOLIO_SCANS_PULSE_SQL, [tenantId, folioId, userId])
  const row = result.rows[0] || {}
  return { n: Number(row.n || 0), digest: String(row.digest ?? '0') }
}
