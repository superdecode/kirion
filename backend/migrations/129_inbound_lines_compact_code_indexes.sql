-- Migration 129: Expression indexes for exact Rastreo search over inbound_lines
--
-- GET /rastreo/buscar (mode=exact, the default in Rastreo and Surtido) matched
-- inbound_lines with an OR that mixed inbound_lines and inbound_orders columns, so
-- Postgres ran a parallel seq scan of inbound_lines (419k rows, 332 MB) on every
-- search: about 12s. In the Postgres logs of 2026-12-09 one of these ran at 17:16 UTC
-- among statement timeouts, and the database restarted at 17:20 UTC.
--
-- buildInboundLinesWhere() in rastreo.routes.js now filters inbound_lines by the
-- compact code. The expressions below must stay textually identical to compactExpr()
-- there, or the planner won't use them.
--
-- Plain CREATE INDEX because scripts/run-migration.js wraps each file in a transaction,
-- and that blocks writes to inbound_lines while it builds. In production, create them by
-- hand first, outside the shift, with autocommit:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inbound_lines_barcode_compact
--     ON inbound_lines (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(custom_box_barcode, '')), '[^A-Z0-9]', '', 'g')));
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inbound_lines_box_type_compact
--     ON inbound_lines (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(box_type, '')), '[^A-Z0-9]', '', 'g')));
-- IF NOT EXISTS then turns this file into a no-op.

CREATE INDEX IF NOT EXISTS idx_inbound_lines_barcode_compact
  ON inbound_lines (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(custom_box_barcode, '')), '[^A-Z0-9]', '', 'g')));

CREATE INDEX IF NOT EXISTS idx_inbound_lines_box_type_compact
  ON inbound_lines (tenant_id, (REGEXP_REPLACE(UPPER(COALESCE(box_type, '')), '[^A-Z0-9]', '', 'g')));

ANALYZE inbound_lines;
