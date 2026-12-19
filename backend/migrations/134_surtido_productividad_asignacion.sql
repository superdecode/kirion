-- Migration 134: Productividad de Surtido basada en la asignacion de surtidores.
-- OBC y cajas salen de pick_order_tracking (surtidor asignado a la orden); solo se captura
-- asistencia y errores por surtidor y dia, mas la meta de cada dia.
-- Reemplaza las tablas de la migracion 133 (prod_pickers y prod_picker_daily), que estaban vacias.
-- Not applied automatically: MIGRATION_FILES=134_surtido_productividad_asignacion.sql npm run db:migrate

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM prod_picker_daily LIMIT 1) OR EXISTS (SELECT 1 FROM prod_pickers LIMIT 1) THEN
    RAISE EXCEPTION 'prod_pickers / prod_picker_daily tienen datos; no se reemplazan';
  END IF;
END $$;

DROP TABLE IF EXISTS prod_picker_daily;
DROP TABLE IF EXISTS prod_pickers;

-- Asistencia y errores por surtidor y dia. La clave es el nombre normalizado (mayusculas, sin espacios extra).
CREATE TABLE prod_picker_daily (
  id               BIGSERIAL PRIMARY KEY,
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  surtidor_key     TEXT NOT NULL,
  surtidor_nombre  TEXT NOT NULL,
  fecha            DATE NOT NULL,
  errores          INTEGER NOT NULL DEFAULT 0 CHECK (errores >= 0),
  asistencia       VARCHAR(24) NOT NULL DEFAULT 'Asistió'
                   CHECK (asistencia IN ('Asistió', 'Falta injustificada', 'Falta justificada', 'Descanso')),
  observaciones    TEXT NULL,
  updated_by       TEXT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, fecha, surtidor_key)
);
CREATE INDEX idx_prod_picker_daily_fecha ON prod_picker_daily (tenant_id, fecha);

-- Meta del dia (OBC y cajas por surtidor). Sin fila, aplica la meta de la configuracion.
CREATE TABLE prod_day_goals (
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  fecha       DATE NOT NULL,
  meta_obc    INTEGER NOT NULL CHECK (meta_obc > 0),
  meta_cajas  INTEGER NOT NULL CHECK (meta_cajas > 0),
  updated_by  TEXT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, fecha)
);

ALTER TABLE prod_picker_daily ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON prod_picker_daily
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE prod_day_goals ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON prod_day_goals
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
