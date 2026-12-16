-- Consolidated picking waves (surtido consolidado): small orders picked together on one pallet.
-- Not applied automatically: run it by hand once, before turning the feature on.
CREATE TABLE IF NOT EXISTS pick_waves (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  wave_number      VARCHAR(30) NOT NULL,
  destination      TEXT NOT NULL,
  surtidor_id      INTEGER NULL,
  surtidor_nombre  TEXT NULL,
  status           VARCHAR(12) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_by       TEXT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, wave_number)
);

CREATE TABLE IF NOT EXISTS pick_wave_orders (
  id                 BIGSERIAL PRIMARY KEY,
  wave_id            UUID NOT NULL REFERENCES pick_waves(id) ON DELETE CASCADE,
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outbound_order_no  TEXT NOT NULL,
  position           INTEGER NOT NULL,
  destination        TEXT NULL,
  box_codes          JSONB NOT NULL,
  released_at        TIMESTAMPTZ NULL
);

-- An order can only be in one live wave.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pick_wave_orders_live
  ON pick_wave_orders (tenant_id, outbound_order_no) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_pick_wave_orders_wave ON pick_wave_orders (wave_id);
CREATE INDEX IF NOT EXISTS idx_pick_waves_recent ON pick_waves (tenant_id, created_at DESC);

ALTER TABLE pick_waves ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pick_waves;
CREATE POLICY tenant_isolation ON pick_waves
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE pick_wave_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pick_wave_orders;
CREATE POLICY tenant_isolation ON pick_wave_orders
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
