-- Migration 118: indices de la importacion (inv_scans, inv_sessions, import_batches)
--
-- La revision de codigos ya registrados de la importacion consulta por tenant y
-- codigo en cada grupo.
--
-- ORDEN DE DESPLIEGUE: 117 (columnas y tabla, sin indices) -> publicar backend ->
-- procedimiento manual CONCURRENTLY de abajo -> runner con la 118. Ninguna consulta
-- depende de estos indices para dar el resultado correcto.
--
-- APLICAR FUERA DE HORARIO: las escrituras en inv_scans (captura de inventario)
-- quedan bloqueadas mientras se construye el indice.
--
-- Va separado de la 117: run-migration.js envuelve cada archivo en su propia
-- transaccion, asi que los bloqueos de ALTER TABLE ya se liberaron al construirlo.
-- Plain CREATE INDEX porque CONCURRENTLY no puede correr dentro de una
-- transaccion. Si ya se creo a mano con CONCURRENTLY, IF NOT EXISTS no hace nada.
--
-- PROCEDIMIENTO MANUAL CON CONCURRENTLY (recomendado en produccion). Correr cada
-- sentencia por separado, fuera de transaccion (psql con autocommit), ANTES del runner:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inv_scans_tenant_code
--     ON inv_scans(tenant_id, normalized_code);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inv_scans_tenant_code2
--     ON inv_scans(tenant_id, code2) WHERE code2 IS NOT NULL;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inv_sessions_import_batch
--     ON inv_sessions(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_import_batches_tenant
--     ON import_batches(tenant_id, created_at DESC);
--
-- Si una falla o se cancela, deja un indice INVALIDO que IF NOT EXISTS daria por bueno.
-- Verificar despues de cada una:
--
--   SELECT indexrelid::regclass AS indice, indisvalid
--   FROM pg_index
--   WHERE indexrelid IN ('idx_inv_scans_tenant_code'::regclass, 'idx_inv_scans_tenant_code2'::regclass,
--     'idx_inv_sessions_import_batch'::regclass, 'idx_import_batches_tenant'::regclass);
--
-- Todos deben salir indisvalid = true. Si alguno sale false: DROP INDEX CONCURRENTLY
-- <indice>; y repetir la sentencia. Despues correr el runner (esta migracion no hace nada).

CREATE INDEX IF NOT EXISTS idx_inv_scans_tenant_code
  ON inv_scans(tenant_id, normalized_code);

-- La misma consulta tambien busca el codigo secundario.
CREATE INDEX IF NOT EXISTS idx_inv_scans_tenant_code2
  ON inv_scans(tenant_id, code2)
  WHERE code2 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inv_sessions_import_batch
  ON inv_sessions(tenant_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_import_batches_tenant
  ON import_batches(tenant_id, created_at DESC);

INSERT INTO schema_migrations (version, description)
VALUES ('118', 'inv_scans_normalized_code_index')
ON CONFLICT (version) DO NOTHING;
