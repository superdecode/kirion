-- Migration 122: marca de importado de Recepcion
--
-- Mismo patron que la 120 (DropScan): un import_batches por archivo confirmado (modulo
-- 'recepcion') y una columna nula que lo referencia en cada tabla que el importador escribe.
-- Solo ALTER TABLE ... ADD COLUMN IF NOT EXISTS de columnas que aceptan nulos y no tienen
-- valor por omision: es un cambio de metadatos, no reescribe ni recorre las tablas.
-- Las tablas hijas (inbound_lines 300 MB, inbound_scan_events 200 MB) llevan la columna sin
-- clave foranea: asi no hay que validar nada contra ellas.
--
-- ORDEN DE DESPLIEGUE: aplicar esta migracion ANTES de publicar el backend del importador
-- de Recepcion (sus listados y filtros leen estas columnas). Hasta entonces nada la usa.
-- El codigo no depende de indices para ser correcto; los indices se crean aparte, a mano y
-- con CONCURRENTLY, fuera de horario.
--
-- run-migration.js aplica TODOS los archivos pendientes salvo que se indique cuales.
-- Comando exacto:
--   MIGRATION_FILES=122_import_recepcion.sql npm run db:migrate

-- El ALTER TABLE pide bloqueo exclusivo: si no lo consigue pronto, falla en lugar de dejar
-- en cola (y bloquear) las escrituras que llegan detras.
SET LOCAL lock_timeout = '5s';

ALTER TABLE inbound_orders ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES import_batches(id);
ALTER TABLE inbound_orders ADD COLUMN IF NOT EXISTS import_reference TEXT;
ALTER TABLE inbound_lines ADD COLUMN IF NOT EXISTS import_batch_id UUID;
ALTER TABLE inbound_scan_events ADD COLUMN IF NOT EXISTS import_batch_id UUID;

INSERT INTO schema_migrations (version, description)
VALUES ('122', 'import_recepcion')
ON CONFLICT (version) DO NOTHING;
