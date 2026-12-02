-- Migration 121: indices de la importacion de DropScan (tarimas y guias)
--
-- La revision de guias ya registradas consulta por tenant y codigo en cada tarima
-- importada, y el filtro "Importados" del listado por tenant y lote.
--
-- OPCIONAL: esta migracion no es necesaria para que la importacion funcione.
-- idx_guias_codigo (guias(codigo_guia), initDb.js) ya sirve a la busqueda de
-- duplicados; los dos indices de aqui solo la aceleran (tenant + codigo) y aceleran
-- el filtro "Importados". Si se decide crearlos, hacerlo asi (procedimiento mas abajo):
-- CONCURRENTLY a mano fuera de horario, no con el runner en caliente.
--
-- OJO: el runner (scripts/run-migration.js) aplica TODOS los archivos pendientes
-- salvo que MIGRATION_FILES limite la lista. Al desplegar la 120, usar siempre:
--
--   cd backend && MIGRATION_FILES=120_import_dropscan.sql npm run db:migrate
--
-- y solo cuando los indices ya existan (o se acepte el bloqueo, fuera de horario):
--
--   cd backend && MIGRATION_FILES=121_import_dropscan_indexes.sql npm run db:migrate
--
-- ORDEN DE DESPLIEGUE: 120 (columnas, sin indices) -> publicar backend ->
-- procedimiento manual CONCURRENTLY de abajo -> runner con la 121. Ninguna consulta
-- depende de estos indices para dar el resultado correcto.
--
-- APLICAR FUERA DE HORARIO: las escrituras en guias y tarimas (captura de DropScan)
-- quedan bloqueadas mientras se construye un indice no concurrente.
--
-- Va separado de la 120: run-migration.js envuelve cada archivo en su propia
-- transaccion. Plain CREATE INDEX porque CONCURRENTLY no puede correr dentro de una
-- transaccion. Si ya se creo a mano con CONCURRENTLY, IF NOT EXISTS no hace nada.
--
-- PROCEDIMIENTO MANUAL CON CONCURRENTLY (recomendado en produccion). Correr cada
-- sentencia por separado, fuera de transaccion (psql con autocommit), ANTES del runner:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tarimas_import_batch
--     ON tarimas(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_guias_tenant_codigo
--     ON guias(tenant_id, codigo_guia);
--
-- Si una falla o se cancela, deja un indice INVALIDO que IF NOT EXISTS daria por bueno.
-- Verificar despues de cada una:
--
--   SELECT indexrelid::regclass AS indice, indisvalid
--   FROM pg_index
--   WHERE indexrelid IN ('idx_tarimas_import_batch'::regclass, 'idx_guias_tenant_codigo'::regclass);
--
-- Todos deben salir indisvalid = true. Si alguno sale false: DROP INDEX CONCURRENTLY
-- <indice>; y repetir la sentencia. Despues correr el runner (esta migracion no hace nada).

CREATE INDEX IF NOT EXISTS idx_tarimas_import_batch
  ON tarimas(tenant_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_guias_tenant_codigo
  ON guias(tenant_id, codigo_guia);

INSERT INTO schema_migrations (version, description)
VALUES ('121', 'import_dropscan_indexes')
ON CONFLICT (version) DO NOTHING;
