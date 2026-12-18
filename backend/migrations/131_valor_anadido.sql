-- Migration 131: modulo Valor Anadido (etiquetado de ordenes OBC).
-- Solo agrega tablas e indices. No modifica ni borra datos existentes.
-- Reversa: backend/migrations/down/131_valor_anadido.down.sql
--
-- va_orders es la unica fuente de verdad del estado de etiquetado: Rastreo y
-- Validacion de Despacho leen de aqui. Una orden sin fila se muestra "Sin registro".
-- La productividad se deriva de va_orders (status = 'completed'), por eso reabrir
-- una orden retira sus creditos y completarla otra vez los acredita una sola vez.

-- Operadores de etiquetado. Es personal distinto de los surtidores (pick_surtidores): no se mezclan.
CREATE TABLE IF NOT EXISTS va_operadores (
  id          SERIAL PRIMARY KEY,
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre      TEXT NOT NULL,
  activo      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_va_operadores_tenant_nombre
  ON va_operadores (tenant_id, lower(nombre)) WHERE activo = true;

-- Equipos guardados (se desactivan, nunca se borran: tienen historial).
CREATE TABLE IF NOT EXISTS va_teams (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre      TEXT NOT NULL,
  activo      BOOLEAN NOT NULL DEFAULT true,
  created_by  INTEGER,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_va_teams_tenant_nombre
  ON va_teams (tenant_id, lower(nombre)) WHERE activo = true;
CREATE INDEX IF NOT EXISTS idx_va_teams_tenant ON va_teams (tenant_id);

-- Integrantes de un equipo guardado.
CREATE TABLE IF NOT EXISTS va_team_members (
  team_id      UUID NOT NULL REFERENCES va_teams(id) ON DELETE CASCADE,
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  operador_id  INTEGER NOT NULL REFERENCES va_operadores(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, operador_id)
);
CREATE INDEX IF NOT EXISTS idx_va_team_members_tenant ON va_team_members (tenant_id);
CREATE INDEX IF NOT EXISTS idx_va_team_members_operador ON va_team_members (operador_id);

-- Una fila por orden. `members` es la copia de los integrantes al asignar: cambiar
-- despues el equipo guardado no la toca.
CREATE TABLE IF NOT EXISTS va_orders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outbound_order_no   TEXT NOT NULL,
  requiere_etiquetado BOOLEAN NOT NULL DEFAULT true,
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'assigned', 'completed')),
  assignee_kind       TEXT CHECK (assignee_kind IN ('individual', 'team')),
  team_id             UUID REFERENCES va_teams(id) ON DELETE SET NULL,
  team_nombre         TEXT,
  members             JSONB NOT NULL DEFAULT '[]'::jsonb,
  cajas               INTEGER,
  piezas              NUMERIC,
  -- Configuracion de etiquetado. NULL = lo detectado automaticamente desde la hoja.
  etiqueta_cajas      BOOLEAN,            -- cajas exteriores
  cajas_etiquetas     INTEGER,
  etiqueta_sku        BOOLEAN,            -- etiqueta interna de producto (SKU)
  sku_codigo          TEXT,
  sku_etiquetas       INTEGER,
  -- Lo detectado desde la hoja al asignar o completar (sirve para contar etiquetas en reportes).
  auto_cajas          BOOLEAN,
  auto_sku            BOOLEAN,
  auto_sku_codigo     TEXT,
  -- Anormalidad abierta (no se encuentra la orden o el material). Mientras exista no se completa.
  anomalia_motivo     TEXT CHECK (anomalia_motivo IN ('orden_no_encontrada', 'material_no_encontrado', 'otro')),
  anomalia_nota       TEXT,
  anomalia_at         TIMESTAMPTZ,
  anomalia_por        TEXT,
  assigned_at         TIMESTAMPTZ,
  assigned_by_user_id INTEGER,
  assigned_by_nombre  TEXT,
  completed_at        TIMESTAMPTZ,
  completed_by_user_id INTEGER,
  completed_by_nombre TEXT,
  reopen_count        INTEGER NOT NULL DEFAULT 0,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT va_orders_members_array CHECK (jsonb_typeof(members) = 'array'),
  CONSTRAINT va_orders_completed_has_date CHECK (status <> 'completed' OR completed_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_va_orders_unique
  ON va_orders (tenant_id, outbound_order_no);
CREATE INDEX IF NOT EXISTS idx_va_orders_status
  ON va_orders (tenant_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_va_orders_completed_at
  ON va_orders (tenant_id, completed_at) WHERE status = 'completed';
CREATE INDEX IF NOT EXISTS idx_va_orders_members
  ON va_orders USING gin (members jsonb_path_ops);

-- Historial de cada asignacion, reasignacion, cambio de integrantes, termino y reapertura.
-- `operador_nombres` es quien etiqueto; actor_* es el usuario del sistema que lo registro.
CREATE TABLE IF NOT EXISTS va_order_events (
  id                BIGSERIAL PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outbound_order_no TEXT NOT NULL,
  action            TEXT NOT NULL
                    CHECK (action IN ('assign', 'reassign', 'unassign', 'members_update', 'complete', 'reopen', 'config', 'note', 'anomaly', 'anomaly_resolved')),
  from_status       TEXT,
  to_status         TEXT,
  members           JSONB NOT NULL DEFAULT '[]'::jsonb,
  team_nombre       TEXT,
  operador_nombres  TEXT,
  actor_user_id     INTEGER,
  actor_nombre      TEXT,
  reason            TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_va_order_events_order
  ON va_order_events (tenant_id, outbound_order_no, created_at DESC);

-- RLS por tenant, igual que pick_order_tracking (migracion 042).
ALTER TABLE va_operadores ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON va_operadores;
CREATE POLICY tenant_isolation ON va_operadores
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE va_teams ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON va_teams;
CREATE POLICY tenant_isolation ON va_teams
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE va_team_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON va_team_members;
CREATE POLICY tenant_isolation ON va_team_members
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE va_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON va_orders;
CREATE POLICY tenant_isolation ON va_orders
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE va_order_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON va_order_events;
CREATE POLICY tenant_isolation ON va_order_events
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
