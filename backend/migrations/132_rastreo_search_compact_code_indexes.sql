-- Migration 132: expression indexes for exact Rastreo search over Despacho and Surtido box status.
--
-- GET /rastreo/buscar (mode=exact) matches these tables by the "compact" code:
--   REGEXP_REPLACE(UPPER(COALESCE(col, '')), '[^A-Z0-9]', '', 'g') = $3
-- No index covered that expression, so each search scanned dispatch_order_scans (~325k rows) and
-- pick_box_status (~398k rows); queries averaged 2-3s and hit the 5s search cap (SQLSTATE 57014).
-- Same fix as migrations 119 and 129. The expressions must stay textually identical to
-- compactExpr() in backend/src/modules/inventory/routes/rastreo.routes.js, or the planner ignores them.
--
-- Plain CREATE INDEX because scripts/run-migration.js wraps each file in a transaction; it blocks
-- writes to those tables for a few seconds while building. To avoid that, run the CONCURRENTLY
-- versions by hand in the SQL Editor first; IF NOT EXISTS then makes this file a no-op.

CREATE INDEX IF NOT EXISTS idx_dispatch_scans_caja_compact
  ON dispatch_order_scans (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(codigo_caja, '')), '[^A-Z0-9]', '', 'g')));

CREATE INDEX IF NOT EXISTS idx_dispatch_folio_orders_obc_compact
  ON dispatch_folio_orders (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(outbound_order_no, '')), '[^A-Z0-9]', '', 'g')));

CREATE INDEX IF NOT EXISTS idx_dispatch_folios_numero_compact
  ON dispatch_folios (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(folio_numero, '')), '[^A-Z0-9]', '', 'g')));

CREATE INDEX IF NOT EXISTS idx_pick_box_status_box_compact
  ON pick_box_status (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(box_code, '')), '[^A-Z0-9]', '', 'g')));

CREATE INDEX IF NOT EXISTS idx_pick_box_status_order_compact
  ON pick_box_status (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(outbound_order_no, '')), '[^A-Z0-9]', '', 'g')));

ANALYZE dispatch_order_scans;
ANALYZE dispatch_folio_orders;
ANALYZE dispatch_folios;
ANALYZE pick_box_status;
