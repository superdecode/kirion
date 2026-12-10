// Single-session policy: when an account logs in on a second device while another
// device was active in the last ACTIVE_WINDOW_SECONDS, the older device gets
// GRACE_SECONDS (2 min) to save its work (the app shows a countdown and sends its offline
// queue), then it signs itself out.
//
// SINGLE_SESSION_MODE: off (nothing recorded) | observe (default: record and count,
// never sign anyone out) | enforce (start the countdown on the older devices).
// Every function takes `run(sql, params)` so the policy is testable without a database.

export const GRACE_SECONDS = 120
export const ACTIVE_WINDOW_SECONDS = 120

const MODES = ['off', 'observe', 'enforce']

export function sessionMode(env = process.env) {
  const mode = String(env.SINGLE_SESSION_MODE || '').trim().toLowerCase()
  return MODES.includes(mode) ? mode : 'observe'
}

// Admins and supervisors commonly use a PC and a phone on purpose.
export function isExemptFromSingleSession(user, env = process.env) {
  if (String(env.SINGLE_SESSION_EXEMPT_ADMINS || 'true').toLowerCase() === 'false') return false
  return user?.es_admin_tenant === true
}

export async function registerLogin(run, { jti, tenantId, userId, deviceId, ip, userAgent, mode, exempt }) {
  if (mode === 'off') return { others: 0, evicting: 0 }

  // Logging in again on the same device replaces that device's earlier sessions.
  if (deviceId) {
    await run(
      `UPDATE user_sessions SET ended_at = now()
       WHERE tenant_id = $1 AND user_id = $2 AND device_id = $4 AND jti <> $3 AND ended_at IS NULL`,
      [tenantId, userId, jti, deviceId]
    )
  }

  await run(
    `INSERT INTO user_sessions (jti, tenant_id, user_id, device_id, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (jti) DO NOTHING`,
    [jti, tenantId, userId, deviceId || null, ip || null, userAgent || null]
  )

  const others = await run(
    `SELECT jti FROM user_sessions
     WHERE tenant_id = $1 AND user_id = $2 AND jti <> $3
       AND ($4::text IS NULL OR device_id IS DISTINCT FROM $4)
       AND ended_at IS NULL
       AND last_seen_at > now() - make_interval(secs => $5)`,
    [tenantId, userId, jti, deviceId || null, ACTIVE_WINDOW_SECONDS]
  )
  const count = others.rows.length
  if (mode !== 'enforce' || exempt || count === 0) return { others: count, evicting: 0 }

  // COALESCE: a countdown already running is never pushed back by a later login.
  await run(
    `UPDATE user_sessions
     SET evict_at = COALESCE(evict_at, now() + make_interval(secs => $5))
     WHERE tenant_id = $1 AND user_id = $2 AND jti <> $3
       AND ($4::text IS NULL OR device_id IS DISTINCT FROM $4)
       AND ended_at IS NULL
       AND last_seen_at > now() - make_interval(secs => $6)`,
    [tenantId, userId, jti, deviceId || null, GRACE_SECONDS, ACTIVE_WINDOW_SECONDS]
  )
  return { others: count, evicting: count }
}

// Heartbeat + status in one statement. A token with no row (issued before the feature,
// or already ended) is reported as ok: it keeps working exactly as before.
export async function getSessionStatus(run, jti) {
  const result = await run(
    `UPDATE user_sessions SET last_seen_at = now()
     WHERE jti = $1 AND ended_at IS NULL
     RETURNING evict_at IS NOT NULL AS evicting,
               (evict_at IS NOT NULL AND evict_at <= now()) AS expired,
               CASE WHEN evict_at IS NULL THEN NULL
                    ELSE GREATEST(0, CEIL(EXTRACT(EPOCH FROM (evict_at - now()))))::int END AS seconds_left`,
    [jti]
  )
  const row = result.rows[0]
  if (!row || !row.evicting) return { state: 'ok', secondsLeft: null }
  if (row.expired) return { state: 'expired', secondsLeft: 0 }
  return { state: 'evicting', secondsLeft: Number(row.seconds_left) }
}

export async function endSession(run, jti) {
  await run('UPDATE user_sessions SET ended_at = now() WHERE jti = $1 AND ended_at IS NULL', [jti])
}
