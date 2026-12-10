-- One row per login (jti). Lets the system see which devices use an account at the same
-- time and give the older device a grace period (evict_at) before it signs out.
-- Not applied automatically: run it by hand once, before turning the feature on.
CREATE TABLE IF NOT EXISTS user_sessions (
  jti          VARCHAR(64) PRIMARY KEY,
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  device_id    VARCHAR(64) NULL,
  ip_address   VARCHAR(45) NULL,
  user_agent   TEXT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  evict_at     TIMESTAMPTZ NULL,
  ended_at     TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_active
  ON user_sessions (tenant_id, user_id, last_seen_at DESC)
  WHERE ended_at IS NULL;
