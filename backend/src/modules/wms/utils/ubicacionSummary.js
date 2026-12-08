/** Shown instead of a single location when a session's boxes sit in several locations. */
export const MULTIPLE_UBICACION_LABEL = 'Múltiples'

/**
 * SQL scalar subquery summarizing the locations of a session's valid scans:
 * the location itself when there is one, MULTIPLE_UBICACION_LABEL when there are
 * several, NULL when no scan carries one. The label is a constant, never user input.
 *
 * @param {string} sessionParam placeholder holding the session id, e.g. '$1'
 * @param {string} tenantParam placeholder holding the tenant id, e.g. '$2'
 */
export function sessionUbicacionSummarySql(sessionParam, tenantParam) {
  return `(SELECT CASE WHEN COUNT(DISTINCT TRIM(ubicacion_nota)) > 1
                       THEN '${MULTIPLE_UBICACION_LABEL}'
                       ELSE MAX(TRIM(ubicacion_nota)) END
           FROM pick_events
           WHERE session_id = ${sessionParam} AND tenant_id = ${tenantParam}
             AND scan_result = 'ok' AND NULLIF(TRIM(ubicacion_nota), '') IS NOT NULL)`
}

/** Aggregate over several sessions of one order: single value, or the label when they differ. */
export const ORDER_UBICACION_AGGREGATE_SQL = `CASE WHEN COUNT(DISTINCT NULLIF(TRIM(ubicacion_nota), '')) > 1
  THEN '${MULTIPLE_UBICACION_LABEL}' ELSE MAX(NULLIF(TRIM(ubicacion_nota), '')) END`
