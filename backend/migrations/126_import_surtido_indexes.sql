-- OPCIONAL. Requiere 123_import_surtido.sql. El codigo funciona sin estos indices.
-- El runner aplica TODOS los archivos pendientes salvo que se indique MIGRATION_FILES.
-- cd backend && MIGRATION_FILES=126_import_surtido_indexes.sql npm run db:migrate
--
-- ORDEN DE DESPLIEGUE: 123, publicar backend, crear los indices con
-- CONCURRENTLY a mano fuera de horario y luego registrar 126 con el runner.
-- El runner usa transacciones. CREATE INDEX sin CONCURRENTLY bloquea escrituras
-- durante la construccion, especialmente en pick_events (190 MB).
--
-- Con autocommit, antes del runner:
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pick_events_import_session
--   ON pick_events(session_id) WHERE import_batch_id IS NOT NULL;
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pick_sessions_import_batch
--   ON pick_sessions(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
--
-- Verificar que los dos indices tienen indisvalid = true en pg_index. Si algun
-- indice queda invalido, eliminarlo con DROP INDEX CONCURRENTLY y recrearlo
-- antes del runner. IF NOT EXISTS no corrige un indice invalido.

CREATE INDEX IF NOT EXISTS idx_pick_events_import_session
  ON pick_events(session_id) WHERE import_batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pick_sessions_import_batch
  ON pick_sessions(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;

INSERT INTO schema_migrations (version, description)
VALUES ('126', 'import_surtido_indexes')
ON CONFLICT (version) DO NOTHING;
