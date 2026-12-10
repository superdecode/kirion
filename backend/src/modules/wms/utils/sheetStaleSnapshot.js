// Last-resort copy of a Google Sheet served when Google cannot be reached.
//
// The lookup must stay bounded: this table once held a 63 MB snapshot written before
// the 1.5 MB write cap existed, and every failed Google fetch re-read it from the
// database (hundreds of GB of egress). Only recent rows within the size cap qualify;
// anything older is wrong for warehouse use anyway.

export const STALE_SHEET_MAX_AGE_HOURS = 24

export async function readStaleSheetSnapshot(tQuery, { pgKey, tenantId, maxBytes }) {
  try {
    const result = await tQuery(
      `SELECT data FROM wms_cache
       WHERE key = $1 AND tenant_id = $2
         AND created_at > now() - make_interval(hours => $3::int)
         AND pg_column_size(data) <= $4`,
      [pgKey, tenantId, STALE_SHEET_MAX_AGE_HOURS, maxBytes]
    )
    return result.rows[0]?.data ?? null
  } catch {
    return null
  }
}
