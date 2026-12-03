-- OPCIONAL. Requiere 122_import_recepcion.sql. El codigo funciona sin estos indices.
-- El runner aplica TODOS los archivos pendientes salvo que se indique MIGRATION_FILES.
-- cd backend && MIGRATION_FILES=127_import_recepcion_indexes.sql npm run db:migrate
--
-- ORDEN DE DESPLIEGUE: 122, publicar backend, crear los indices con
-- CONCURRENTLY a mano fuera de horario y luego registrar 127 con el runner.
-- El runner usa transacciones. CREATE INDEX sin CONCURRENTLY bloquea escrituras
-- durante la construccion en inbound_orders, inbound_lines e inbound_scan_events.
--
-- Con autocommit, antes del runner, ejecutar cada sentencia por separado:
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inbound_orders_import_batch
--   ON inbound_orders(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inbound_lines_import_batch
--   ON inbound_lines(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inbound_scan_events_import_batch
--   ON inbound_scan_events(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
--
-- Verificar que los tres indices tienen indisvalid = true en pg_index. Si algun
-- indice queda invalido, eliminarlo con DROP INDEX CONCURRENTLY y recrearlo
-- antes del runner. IF NOT EXISTS no corrige un indice invalido.

CREATE INDEX IF NOT EXISTS idx_inbound_orders_import_batch
  ON inbound_orders(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbound_lines_import_batch
  ON inbound_lines(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbound_scan_events_import_batch
  ON inbound_scan_events(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;

INSERT INTO schema_migrations (version, description)
VALUES ('127', 'import_recepcion_indexes')
ON CONFLICT (version) DO NOTHING;
