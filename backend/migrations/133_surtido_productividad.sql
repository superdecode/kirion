-- Migration 133: Productividad de Surtido (surtidores y validadores).
-- Not applied automatically: run it by hand once, before turning the feature on.
--   MIGRATION_FILES=133_surtido_productividad.sql npm run db:migrate

-- Metas y reglas de puntos por tenant (una fila). Los valores vacios usan los de fabrica del codigo.
CREATE TABLE IF NOT EXISTS prod_settings (
  tenant_id   UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  settings    JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by  TEXT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Surtidores (quienes recolectan las cajas). Los validadores salen del sistema, no se registran aqui.
CREATE TABLE IF NOT EXISTS prod_pickers (
  id             BIGSERIAL PRIMARY KEY,
  tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre         TEXT NOT NULL,
  tipo           VARCHAR(10) NOT NULL DEFAULT 'interno' CHECK (tipo IN ('interno', 'maquila')),
  participa_bono BOOLEAN NOT NULL DEFAULT true,
  activo         BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, nombre)
);

-- Captura diaria por surtidor (equivale a la hoja "Captura Diaria" del Excel de bono).
CREATE TABLE IF NOT EXISTS prod_picker_daily (
  id            BIGSERIAL PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  picker_id     BIGINT NOT NULL REFERENCES prod_pickers(id) ON DELETE CASCADE,
  fecha         DATE NOT NULL,
  obc           INTEGER NOT NULL DEFAULT 0 CHECK (obc >= 0),
  cajas         INTEGER NOT NULL DEFAULT 0 CHECK (cajas >= 0),
  errores       INTEGER NOT NULL DEFAULT 0 CHECK (errores >= 0),
  horas_te      NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (horas_te >= 0),
  asistencia    VARCHAR(24) NOT NULL DEFAULT 'Asistió'
                CHECK (asistencia IN ('Asistió', 'Falta injustificada', 'Falta justificada', 'Descanso')),
  observaciones TEXT NULL,
  updated_by    TEXT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, picker_id, fecha)
);
CREATE INDEX IF NOT EXISTS idx_prod_picker_daily_fecha ON prod_picker_daily (tenant_id, fecha);

ALTER TABLE prod_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON prod_settings;
CREATE POLICY tenant_isolation ON prod_settings
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE prod_pickers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON prod_pickers;
CREATE POLICY tenant_isolation ON prod_pickers
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE prod_picker_daily ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON prod_picker_daily;
CREATE POLICY tenant_isolation ON prod_picker_daily
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
