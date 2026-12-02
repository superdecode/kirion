-- Migration 120: marca de importado en DropScan (tarimas y guias)
--
-- Reutiliza import_batches (migracion 117, modulo = 'dropscan'). import_batch_id
-- marca la tarima y cada guia importada; import_reference guarda la referencia
-- libre del archivo, solo en la tarima. El operador original queda en operador_id.
--
-- ORDEN DE DESPLIEGUE (exacto):
--   1. Correr el runner con la 120 (solo ALTER TABLE ... ADD COLUMN IF NOT EXISTS,
--      sin indices: el bloqueo exclusivo dura milisegundos).
--   2. Publicar el backend que usa estas columnas.
--   3. Fuera de horario, crear los indices con CONCURRENTLY a mano y despues correr
--      el runner con la 121 (procedimiento en el encabezado de la 121).
-- El codigo no depende de los indices para ser correcto, solo para ir rapido.
-- Requiere la 117 aplicada antes (import_batches).
--
-- OJO: el runner (scripts/run-migration.js) aplica TODOS los archivos pendientes
-- salvo que MIGRATION_FILES limite la lista. Para correr solo esta migracion:
--
--   cd backend && MIGRATION_FILES=120_import_dropscan.sql npm run db:migrate
--
-- Sin MIGRATION_FILES tambien aplicaria la 121 (indices sin CONCURRENTLY, ver su
-- encabezado) y cualquier otra migracion pendiente.

-- El ALTER TABLE pide bloqueo exclusivo: si no lo consigue pronto, falla en lugar
-- de dejar en cola (y bloquear) la captura que llega detras.
SET LOCAL lock_timeout = '5s';

ALTER TABLE tarimas ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES import_batches(id);
ALTER TABLE tarimas ADD COLUMN IF NOT EXISTS import_reference TEXT;
ALTER TABLE guias   ADD COLUMN IF NOT EXISTS import_batch_id UUID;

INSERT INTO schema_migrations (version, description)
VALUES ('120', 'import_dropscan')
ON CONFLICT (version) DO NOTHING;
