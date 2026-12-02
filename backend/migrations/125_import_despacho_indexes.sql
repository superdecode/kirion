-- Migration 125: indice de la importacion de Despacho (filtro "Importados")
--
-- El listado de folios con imported=1 filtra por tenant y lote.
--
-- OPCIONAL: esta migracion no es necesaria para que la importacion funcione. El codigo
-- no depende de ningun indice; este solo acelera el filtro "Importados" de Despacho >
-- Folios. La revision de cajas ya escaneadas (dispatch_order_scans) usa el indice
-- existente idx_dispatch_scans_day_caja (tenant_id, codigo_caja, dia), de la 074.
-- Requiere la 124 (124_import_despacho.sql, columna dispatch_folios.import_batch_id). Si se decide crearlo,
-- hacerlo asi (procedimiento mas abajo): CONCURRENTLY a mano fuera de horario, no con el
-- runner en caliente.
--
-- OJO: el runner (scripts/run-migration.js) aplica TODOS los archivos pendientes
-- salvo que MIGRATION_FILES limite la lista. Comando exacto:
--
--   cd backend && MIGRATION_FILES=125_import_despacho_indexes.sql npm run db:migrate
--
-- ORDEN DE DESPLIEGUE: 124 (columnas, sin indices) -> publicar backend ->
-- procedimiento manual CONCURRENTLY de abajo -> runner con la 125 (que no hara nada).
--
-- APLICAR FUERA DE HORARIO: la captura de Despacho (escrituras en dispatch_folios)
-- queda bloqueada mientras se construye un indice no concurrente.
--
-- Va separado de la 124: run-migration.js envuelve cada archivo en su propia
-- transaccion. Plain CREATE INDEX porque CONCURRENTLY no puede correr dentro de una
-- transaccion. Si ya se creo a mano con CONCURRENTLY, IF NOT EXISTS no hace nada.
--
-- PROCEDIMIENTO MANUAL CON CONCURRENTLY (recomendado en produccion). Correr la
-- sentencia fuera de transaccion (psql con autocommit), ANTES del runner:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_dispatch_folios_import_batch
--     ON dispatch_folios(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
--
-- Si falla o se cancela, deja un indice INVALIDO que IF NOT EXISTS daria por bueno.
-- Verificar despues:
--
--   SELECT indexrelid::regclass AS indice, indisvalid
--   FROM pg_index
--   WHERE indexrelid = 'idx_dispatch_folios_import_batch'::regclass;
--
-- Debe salir indisvalid = true. Si sale false: DROP INDEX CONCURRENTLY
-- idx_dispatch_folios_import_batch; y repetir la sentencia. Despues correr el runner
-- (esta migracion no hace nada).

CREATE INDEX IF NOT EXISTS idx_dispatch_folios_import_batch
  ON dispatch_folios(tenant_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;

INSERT INTO schema_migrations (version, description)
VALUES ('125', 'import_despacho_indexes')
ON CONFLICT (version) DO NOTHING;
