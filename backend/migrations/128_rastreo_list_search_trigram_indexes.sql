-- Migration 128: Trigram indexes for the Rastreo order list search (GET /api/rastreo?search=).
--
-- Migration 114 covered GET /api/rastreo/buscar ("Rastrear caja"). The list endpoint
-- filters rastreo_ordenes with ILIKE '%...%' on folio / outbound_order_no / customer_code
-- and looks up boxes in rastreo_cajas with ILIKE '%...%' plus a separator-stripped
-- LIKE '%...%'. None of those can use a btree, so every search scanned the tables and
-- held one of the few pool connections for seconds, which surfaced as 503s on unrelated
-- endpoints (error-event, auth/me, ...).
--
-- The expression index must match the query text exactly to be used:
--   REGEXP_REPLACE(UPPER(COALESCE(box_code_normalized, box_code, '')), '[^A-Z0-9]', '', 'g')
--
-- Plain CREATE INDEX (no CONCURRENTLY) because scripts/run-migration.js wraps each file in
-- one transaction. It blocks writes to these two tables for the build; apply in a quiet
-- moment. Search terms shorter than 3 characters still cannot use trigram indexes.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_rastreo_ordenes_folio_trgm
  ON rastreo_ordenes USING gin (folio gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_rastreo_ordenes_outbound_order_no_trgm
  ON rastreo_ordenes USING gin (outbound_order_no gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_rastreo_ordenes_customer_code_trgm
  ON rastreo_ordenes USING gin (customer_code gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_rastreo_cajas_box_code_trgm
  ON rastreo_cajas USING gin (box_code gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_rastreo_cajas_box_code_normalized_trgm
  ON rastreo_cajas USING gin (box_code_normalized gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_rastreo_cajas_box_code_compact_trgm
  ON rastreo_cajas USING gin (
    (REGEXP_REPLACE(UPPER(COALESCE(box_code_normalized, box_code, '')), '[^A-Z0-9]', '', 'g')) gin_trgm_ops
  );
