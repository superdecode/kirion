import jwt from 'jsonwebtoken'
import { isDatabaseUnavailableError, query } from '../../config/database.js'
import env from '../../config/env.js'
import { createTtlCache } from '../../shared/utils/ttlCache.js'

// Statuses that allow read-only access (frontend shows upgrade prompt)
const READ_ONLY_STATUSES = new Set(['trial_expired', 'expired'])
// Statuses that block access entirely
const BLOCKED_STATUSES = new Set(['suspended', 'rejected', 'pending'])
const TENANT_DB_DEADLINE_MS = parseInt(process.env.TENANT_DB_DEADLINE_MS, 10) || 12000
const NON_RETRYABLE_TENANT_DB_CODES = new Set(['ECHECKOUTTIMEOUT', 'DB_QUERY_DEADLINE'])

// A suspension or plan change can take up to this long to reach a warm instance.
const ttlFromEnv = parseInt(process.env.TENANT_CACHE_TTL_MS, 10)
const TENANT_CACHE_TTL_MS = Number.isFinite(ttlFromEnv) && ttlFromEnv >= 0 ? ttlFromEnv : 30000
const tenantCache = createTtlCache(TENANT_CACHE_TTL_MS)

// Last successful lookup per key, kept past the TTL. When the database cannot answer
// (pool exhausted, pooler blip) the tenant is served from here instead of failing every
// request with a 503: the row it holds (status, plan) changes rarely, and a suspension
// still applies from the stored copy. Bounded so a long outage cannot pin stale data.
const STALE_TENANT_MAX_AGE_MS = parseInt(process.env.TENANT_STALE_MAX_AGE_MS, 10) || 10 * 60 * 1000
const lastGoodTenant = new Map()

export function clearTenantCache() {
  tenantCache.clear()
  lastGoodTenant.clear()
}

function staleTenant(cacheKey) {
  const entry = lastGoodTenant.get(cacheKey)
  if (!entry) return undefined
  if (Date.now() - entry.at > STALE_TENANT_MAX_AGE_MS) {
    lastGoodTenant.delete(cacheKey)
    return undefined
  }
  return entry.tenant
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// Every /api/* request resolves its tenant here, cached per instance (see
// TENANT_CACHE_TTL_MS) so a burst doesn't spend pool connections on it. On a
// cache miss, under a pooled connection (Supavisor) that occasionally drops a connection
// mid-query, this single query becoming a hard failure would 500 the entire
// request. Retry once on the same transient-error classes tenantQueryWithRetry
// already handles in auth.js, so a one-off pooler blip doesn't surface as
// "tenant not found" / 500 to the user.
async function queryTenantWithRetry(sql, params) {
  const execute = () => {
    let timeoutId
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        const error = new Error(`Tenant query exceeded ${TENANT_DB_DEADLINE_MS}ms`)
        error.code = 'DB_QUERY_DEADLINE'
        reject(error)
      }, TENANT_DB_DEADLINE_MS)
    })
    return Promise.race([query(sql, params), timeoutPromise]).finally(() => clearTimeout(timeoutId))
  }

  try {
    return await execute()
  } catch (error) {
    if (!isDatabaseUnavailableError(error) || NON_RETRYABLE_TENANT_DB_CODES.has(error.code)) throw error
    console.warn('[tenantContext] transient DB error, retrying once:', error.code || error.message)
    await sleep(350)
    return execute()
  }
}

function extractSlugFromHost(host) {
  if (!host) return null
  const baseDomain = env.TENANT_BASE_DOMAIN
  const withoutPort = host.split(':')[0]

  if (withoutPort.endsWith(`.${baseDomain}`)) {
    const slug = withoutPort.slice(0, -(baseDomain.length + 1))
    return slug === 'www' ? null : slug
  }

  return null
}

function isLocalDevHost(host) {
  const withoutPort = String(host || '').split(':')[0].trim().toLowerCase()
  if (['localhost', '127.0.0.1', '0.0.0.0'].includes(withoutPort)) return true
  // Private LAN IPs: allow mobile on same local network to use x-tenant-slug header
  return /^(10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+)$/.test(withoutPort)
}

// Decode JWT without verification — only used for tenant routing in dev
function extractTenantIdFromBearer(req) {
  try {
    const authHeader = req.headers['authorization']
    const token = authHeader && authHeader.split(' ')[1]
    if (!token) return null
    const decoded = jwt.decode(token)
    return decoded?.tenant_id || null
  } catch {
    return null
  }
}

// Applies to all /api/* routes except /api/auth, /api/public, /api/admin, /api/health, /api/cron
export async function tenantContext(req, res, next) {
  // x-forwarded-host takes priority (Vercel and other reverse proxies set this to the public hostname)
  const rawHost = req.headers['x-forwarded-host'] || req.headers['host'] || ''
  const host = rawHost.split(',')[0].trim()

  // Allow slug override via header in development
  const slug =
    extractSlugFromHost(host) ||
    (env.NODE_ENV !== 'production' && isLocalDevHost(host) ? req.headers['x-tenant-slug'] : null)

  // Per-request log — gated to non-production to avoid multiplying Vercel log
  // ingestion cost across every polling tab/device.
  if (env.NODE_ENV !== 'production') {
    console.log('[tenantContext] host=' + host + ' baseDomain=' + env.TENANT_BASE_DOMAIN + ' slug=' + (slug || '(none)'))
  }

  // In dev with no subdomain: use tenant_id from JWT (so localhost mirrors the
  // logged-in user's real tenant rather than the placeholder LEGACY_TENANT_ID)
  const jwtTenantId = (!slug && env.NODE_ENV !== 'production')
    ? extractTenantIdFromBearer(req)
    : null

  // Final fallback: static legacy tenant for unauthenticated dev requests
  const useDevFallback = !slug && !jwtTenantId && !!env.LEGACY_TENANT_ID

  if (!slug && !jwtTenantId && !useDevFallback) {
    return res.status(400).json({ error: 'Tenant no identificado' })
  }

  try {
    const tenantParam = slug || (jwtTenantId ?? env.LEGACY_TENANT_ID)
    const byId = !!jwtTenantId || useDevFallback
    const cacheKey = `${byId ? 'id' : 'slug'}:${tenantParam}`

    let tenant = tenantCache.get(cacheKey)
    if (!tenant) {
      let result
      try {
        result = await queryTenantWithRetry(
          byId
            ? 'SELECT id, slug, status, trial_expires_at, subscription_expires_at, current_plan_id FROM tenants WHERE id = $1 LIMIT 1'
            : 'SELECT id, slug, status, trial_expires_at, subscription_expires_at, current_plan_id FROM tenants WHERE slug = $1 LIMIT 1',
          [tenantParam]
        )
      } catch (lookupError) {
        const stale = isDatabaseUnavailableError(lookupError) ? staleTenant(cacheKey) : undefined
        if (!stale) throw lookupError
        console.warn('[tenantContext] DB unavailable, using last known tenant:', lookupError.message)
        // Retried on the next request once the database answers again.
        tenant = stale
      }

      if (!tenant) {
        if (result.rows.length === 0) {
          return res.status(404).json({ error: 'Tenant no encontrado' })
        }

        // Frozen: the same object is shared as req.tenant across cached requests.
        tenant = Object.freeze({ ...result.rows[0] })
        tenantCache.set(cacheKey, tenant)
        lastGoodTenant.set(cacheKey, { tenant, at: Date.now() })
      }
    }

    if (BLOCKED_STATUSES.has(tenant.status)) {
      const messages = {
        suspended: 'Cuenta suspendida. Contacta a soporte.',
        rejected: 'Solicitud rechazada.',
        pending: 'Cuenta pendiente de aprobacion.',
      }
      return res.status(403).json({ error: messages[tenant.status] || 'Acceso denegado' })
    }

    req.tenantId = tenant.id
    req.tenant = tenant
    req.tenantReadOnly = READ_ONLY_STATUSES.has(tenant.status)

    next()
  } catch (err) {
    console.error('[tenantContext] DB error:', err.message)
    if (isDatabaseUnavailableError(err)) {
      return res.status(503).json({ error: 'Servicio no disponible, intenta de nuevo' })
    }
    return res.status(500).json({ error: 'Error interno' })
  }
}

// Enforces read-only restriction for expired/read-only tenants. Safe (read)
// methods always pass so the frontend can still load data and show the upgrade
// prompt; only mutations are blocked. Mirrors moduleGuard's non-GET check so
// core routes mounted without moduleGuard get the same protection.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
export function requireActiveTenant(req, res, next) {
  if (req.tenantReadOnly && !SAFE_METHODS.has(req.method)) {
    return res.status(402).json({
      error: 'Suscripcion vencida. Renueva para continuar.',
      code: 'SUBSCRIPTION_EXPIRED',
    })
  }
  next()
}
