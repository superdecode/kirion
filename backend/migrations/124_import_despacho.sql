-- Migration 124: marca de importado de Despacho
--
-- Mismo patron que la 120 (DropScan): un import_batches por archivo confirmado (modulo
-- 'despacho') y una columna nula que lo referencia en cada tabla que el importador escribe.
-- Solo ALTER TABLE ... ADD COLUMN IF NOT EXISTS de columnas que aceptan nulos y no tienen
-- valor por omision: es un cambio de metadatos, no reescribe ni recorre las tablas.
-- dispatch_order_scans (185 MB) y dispatch_folio_orders llevan la columna sin clave foranea.
--
-- ORDEN DE DESPLIEGUE: aplicar esta migracion ANTES de publicar el backend del importador
-- de Despacho (sus listados y filtros leen estas columnas). Hasta entonces nada la usa.
-- El codigo no depende de indices para ser correcto; los indices se crean aparte, a mano y
-- con CONCURRENTLY, fuera de horario.
--
-- run-migration.js aplica TODOS los archivos pendientes salvo que se indique cuales.
-- Comando exacto:
--   MIGRATION_FILES=124_import_despacho.sql npm run db:migrate

-- El ALTER TABLE pide bloqueo exclusivo: si no lo consigue pronto, falla en lugar de dejar
-- en cola (y bloquear) las escrituras que llegan detras.
SET LOCAL lock_timeout = '5s';

ALTER TABLE dispatch_folios ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES import_batches(id);
ALTER TABLE dispatch_folios ADD COLUMN IF NOT EXISTS import_reference TEXT;
ALTER TABLE dispatch_folio_orders ADD COLUMN IF NOT EXISTS import_batch_id UUID;
ALTER TABLE dispatch_order_scans ADD COLUMN IF NOT EXISTS import_batch_id UUID;

INSERT INTO schema_migrations (version, description)
VALUES ('124', 'import_despacho')
ON CONFLICT (version) DO NOTHING;
