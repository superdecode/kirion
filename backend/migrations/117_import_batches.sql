-- Migration 117: importacion de registros capturados fuera del sistema
--
-- Un import_batches por archivo confirmado. imported_by es quien importa; el
-- operador original queda en operator_id de cada registro.
--
-- ORDEN DE DESPLIEGUE (exacto):
--   1. Correr el runner con la 117 (solo ALTER TABLE ... ADD COLUMN IF NOT EXISTS y la
--      tabla import_batches; sin indices, el bloqueo exclusivo dura milisegundos).
--   2. Publicar el backend que usa estas columnas.
--   3. Fuera de horario, crear los indices con CONCURRENTLY a mano y despues correr
--      el runner con la 118 (procedimiento en el encabezado de la 118).
-- El codigo no depende de los indices para ser correcto, solo para ir rapido.

-- El ALTER TABLE pide bloqueo exclusivo: si no lo consigue pronto, falla en lugar
-- de dejar en cola (y bloquear) la captura que llega detras.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  modulo TEXT NOT NULL,
  file_name TEXT,
  total_rows INTEGER NOT NULL,
  created_count INTEGER NOT NULL DEFAULT 0,   -- filas importadas
  rejected_count INTEGER NOT NULL DEFAULT 0,  -- filas omitidas
  imported_by INTEGER NOT NULL REFERENCES usuarios(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE inv_sessions ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES import_batches(id);
ALTER TABLE inv_sessions ADD COLUMN IF NOT EXISTS import_reference TEXT;
ALTER TABLE inv_scans    ADD COLUMN IF NOT EXISTS import_batch_id UUID;

-- Los indices (import_batches y inv_sessions) viven en la 118, con CONCURRENTLY.

-- RLS, mismo patron que la migracion 108.
ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_batches FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON import_batches;
CREATE POLICY tenant_isolation ON import_batches
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

INSERT INTO schema_migrations (version, description)
VALUES ('117', 'import_batches')
ON CONFLICT (version) DO NOTHING;
