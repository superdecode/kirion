import { Router } from 'express'
import crypto from 'crypto'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import env from '../../config/env.js'
import { isDatabaseUnavailableError, query, tenantQuery } from '../../config/database.js'
import { authenticateToken, auditLog } from '../../shared/middleware/auth.js'
import { forgetAuthEntries } from '../../shared/middleware/authCache.js'
import { sessionMode, isExemptFromSingleSession, registerLogin, getSessionStatus, endSession } from '../services/sessionRegistry.js'
import { normalizeLevel } from '../../shared/middleware/permissions.js'
import { ALL_MODULE_CODES } from '../../shared/constants/moduleCatalog.js'


// Deep-normalize all permission level values in a permissions object
function normalizePermisos(obj) {
  if (!obj || typeof obj !== 'object') return obj
  const result = {}
  for (const [key, val] of Object.entries(obj)) {
    result[key] = typeof val === 'string' ? normalizeLevel(val) : normalizePermisos(val)
  }
  return result
}

function getSafePermisos(user) {
  const rawPermisos = user?.permisos_override || user?.rol_permisos || {}
  if (!rawPermisos) return {}
  if (typeof rawPermisos === 'string') {
    try {
      return normalizePermisos(JSON.parse(rawPermisos))
    } catch (error) {
      console.error('[auth] permisos parse failed:', error.message)
      return {}
    }
  }
  return normalizePermisos(rawPermisos)
}

async function comparePasswordSafe(password, passwordHash) {
  if (typeof password !== 'string' || typeof passwordHash !== 'string' || !passwordHash.trim()) {
    return false
  }
  try {
    return await bcrypt.compare(password, passwordHash)
  } catch (error) {
    console.error('[auth] password compare failed:', error.message)
    return false
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

const AUTH_DB_DEADLINE_MS = parseInt(process.env.AUTH_DB_DEADLINE_MS, 10) || 12000
const NON_RETRYABLE_AUTH_DB_CODES = new Set(['ECHECKOUTTIMEOUT', 'DB_QUERY_DEADLINE'])

async function queryAuthWithRetry(text, params) {
  const execute = () => {
    let timeoutId
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        const error = new Error(`Database query exceeded ${AUTH_DB_DEADLINE_MS}ms`)
        error.code = 'DB_QUERY_DEADLINE'
        reject(error)
      }, AUTH_DB_DEADLINE_MS)
    })
    return Promise.race([query(text, params), timeoutPromise]).finally(() => clearTimeout(timeoutId))
  }

  try {
    return await execute()
  } catch (error) {
    if (!isDatabaseUnavailableError(error) || NON_RETRYABLE_AUTH_DB_CODES.has(error.code)) throw error
    console.warn('[auth] transient DB error, retrying query once:', error.code || error.message)
    await sleep(350)
    return execute()
  }
}

async function tenantQueryAuthWithRetry(tenantId, text, params) {
  const execute = () => {
    let timeoutId
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        const error = new Error(`Tenant database query exceeded ${AUTH_DB_DEADLINE_MS}ms`)
        error.code = 'DB_QUERY_DEADLINE'
        reject(error)
      }, AUTH_DB_DEADLINE_MS)
    })
    return Promise.race([tenantQuery(tenantId, text, params), timeoutPromise]).finally(() => clearTimeout(timeoutId))
  }

  try {
    return await execute()
  } catch (error) {
    if (!isDatabaseUnavailableError(error) || NON_RETRYABLE_AUTH_DB_CODES.has(error.code)) throw error
    console.warn('[auth] transient tenant DB error, retrying query once:', error.code || error.message)
    await sleep(350)
    return execute()
  }
}

function sendAuthServiceError(res, error, label, fallbackMessage = 'Error interno del servidor') {
  if (isDatabaseUnavailableError(error)) {
    console.error(`[${label}] database unavailable:`, error.message)
    return res.status(503).json({ error: 'Servicio temporalmente no disponible. Intenta de nuevo.' })
  }
  console.error(`${label}:`, error)
  return res.status(500).json({ error: fallbackMessage })
}

const router = Router()
const DEFAULT_MODULES = ALL_MODULE_CODES

function isLocalDevHost(host) {
  const withoutPort = String(host || '').split(':')[0].trim().toLowerCase()
  return withoutPort === 'localhost' || withoutPort === '127.0.0.1' || withoutPort === '0.0.0.0'
}

export async function resolveTenantIdFromRequest(req) {
  // x-forwarded-host takes priority (Vercel sets this to the public hostname)
  const rawHost = req.headers['x-forwarded-host'] || req.headers['host'] || ''
  const host = rawHost.split(',')[0].trim()
  const baseDomain = env.TENANT_BASE_DOMAIN
  const withoutPort = host.split(':')[0]

  let slug = null
  if (withoutPort.endsWith(`.${baseDomain}`)) {
    slug = withoutPort.slice(0, -(baseDomain.length + 1))
    if (slug === 'www') slug = null
  } else if (env.NODE_ENV !== 'production' && isLocalDevHost(host) && req.headers['x-tenant-slug']) {
    slug = req.headers['x-tenant-slug']
  }

  console.log('[auth/login] host=' + host + ' baseDomain=' + baseDomain + ' slug=' + (slug || '(none)'))

  if (slug) {
    const res = await queryAuthWithRetry(
      'SELECT id, slug, status FROM tenants WHERE slug = $1 LIMIT 1',
      [slug]
    )
    console.log(`[auth/login] tenant query rows=${res.rows.length}`)
    if (res.rows.length === 0) return null
    const tenant = res.rows[0]
    if (['suspended', 'rejected', 'pending'].includes(tenant.status)) return { blocked: true, status: tenant.status }
    return { id: tenant.id, slug: tenant.slug, status: tenant.status }
  }

  // Fallback: no subdomain — use legacy tenant (single-tenant production or local dev)
  if (env.LEGACY_TENANT_ID) {
    const res = await queryAuthWithRetry(
      'SELECT id, slug, status FROM tenants WHERE id = $1 LIMIT 1',
      [env.LEGACY_TENANT_ID]
    )
    if (res.rows.length === 0) return null
    const tenant = res.rows[0]
    if (['suspended', 'rejected', 'pending'].includes(tenant.status)) return { blocked: true, status: tenant.status }
    return { id: tenant.id, slug: tenant.slug, status: tenant.status }
  }

  return null
}

async function getTenantInfoSafe(tenantId) {
  try {
    const res = await queryAuthWithRetry(
      `SELECT status, trial_expires_at, subscription_expires_at, legal_name, contact_email, contact_phone, current_plan_id, zona_horaria
       FROM tenants WHERE id = $1`,
      [tenantId]
    )
    return res.rows[0] || {}
  } catch (error) {
    console.error('[auth] tenant info lookup failed:', error.message)
    return {}
  }
}

async function getPlanModulesSafe(tenantId) {
  try {
    const res = await queryAuthWithRetry(
      `SELECT p.modules FROM subscriptions s
       JOIN plans p ON s.plan_id = p.id
       WHERE s.tenant_id = $1 AND s.status = 'active'
       ORDER BY s.started_at DESC LIMIT 1`,
      [tenantId]
    )
    const modules = res.rows[0]?.modules
    return Array.isArray(modules) && modules.length > 0 ? modules : DEFAULT_MODULES
  } catch (error) {
    console.error('[auth] plan modules lookup failed:', error.message)
    return DEFAULT_MODULES
  }
}

async function getEnabledModulesSafe(tenantId, fallbackModules = DEFAULT_MODULES) {
  try {
    const res = await queryAuthWithRetry(
      'SELECT module_code FROM tenant_modules WHERE tenant_id = $1 AND enabled = true',
      [tenantId]
    )
    const enabled = res.rows.map(r => r.module_code).filter(Boolean)
    return enabled.length > 0 ? enabled : fallbackModules
  } catch (error) {
    console.error('[auth] tenant_modules lookup failed:', error.message)
    return fallbackModules
  }
}

// POST /api/auth/login
// Resolves tenant from subdomain (Host header). Users are scoped to their tenant.
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body

    if (!email || !password) {
      return res.status(400).json({ error: 'Email y contraseña son requeridos' })
    }

    const tenant = await resolveTenantIdFromRequest(req)
    if (!tenant) {
      return res.status(404).json({
        error: 'Este enlace no corresponde a ninguna empresa registrada. Verifica la URL o contacta a soporte.',
        code: 'TENANT_NOT_FOUND',
      })
    }
    if (tenant.blocked) {
      return res.status(403).json({ error: 'Cuenta no disponible. Contacta a soporte.' })
    }

    const result = await queryAuthWithRetry(
      `SELECT u.*, r.nombre as rol_nombre, r.permisos as rol_permisos
       FROM usuarios u
       LEFT JOIN roles r ON u.rol_id = r.id
       WHERE u.email = $1 AND u.tenant_id = $2`,
      [email.toLowerCase().trim(), tenant.id]
    )

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Credenciales inválidas' })
    }

    const user = result.rows[0]

    if (user.estado !== 'ACTIVO') {
      return res.status(403).json({ error: 'Usuario inactivo o suspendido' })
    }

    const validPassword = await comparePasswordSafe(password, user.password_hash)
    if (!validPassword) {
      return res.status(401).json({ error: 'Credenciales inválidas' })
    }

    try {
      await queryAuthWithRetry(
        'UPDATE usuarios SET ultimo_acceso = CURRENT_TIMESTAMP WHERE id = $1 AND tenant_id = $2',
        [user.id, tenant.id]
      )
    } catch (error) {
      console.error('[auth] ultimo_acceso update failed:', error.message)
    }

    const permisos = getSafePermisos(user)

    const [tenantInfo, modules] = await Promise.all([
      getTenantInfoSafe(tenant.id),
      getPlanModulesSafe(tenant.id),
    ])
    const enabledModules = await getEnabledModulesSafe(tenant.id, modules)

    const jti = crypto.randomBytes(16).toString('hex')
    const payload = {
      id: user.id,
      codigo: user.codigo,
      email: user.email,
      rol_id: user.rol_id,
      rol_nombre: user.rol_nombre,
      es_admin_tenant: user.es_admin_tenant === true,
      tenant_id: tenant.id,
      slug: tenant.slug,
      tenant_status: tenantInfo.status || tenant.status,
      must_change_password: user.must_change_password || false,
      modules,
      jti,
    }

    const token = jwt.sign(payload, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN })

    // Session registry must never block a login (e.g. migration 130 not applied yet).
    let sessionInfo = { others: 0, evicting: 0 }
    try {
      const deviceId = typeof req.body.device_id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(req.body.device_id)
        ? req.body.device_id : null
      sessionInfo = await registerLogin(query, {
        jti, tenantId: tenant.id, userId: user.id, deviceId,
        ip: req.ip, userAgent: req.get('user-agent'),
        mode: sessionMode(), exempt: isExemptFromSingleSession(user),
      })
    } catch (error) {
      console.error('[auth] session registry failed:', error.message)
    }

    await auditLog(req, 'LOGIN', 'usuario', user.id, {
      email: user.email, rol: user.rol_nombre, tenant_id: tenant.id,
      other_active_devices: sessionInfo.others, evicting_devices: sessionInfo.evicting,
    })

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        codigo: user.codigo,
        nombre_completo: user.nombre_completo,
        email: user.email,
        rol_id: user.rol_id,
        rol_nombre: user.rol_nombre,
        es_admin_tenant: user.es_admin_tenant === true,
        permisos,
        avatar_url: user.avatar_url,
        zona_horaria: user.zona_horaria || tenantInfo.zona_horaria || 'America/Mexico_City',
        must_change_password: user.must_change_password || false,
        tour_completado: user.tour_completado || false,
        modules,
        slug: tenant.slug,
        tenant_status: tenantInfo.status || tenant.status,
        tenant_name: tenantInfo.legal_name || '',
        tenant_contact_email: tenantInfo.contact_email || user.email,
        subscription_expires_at: tenantInfo.subscription_expires_at || null,
        trial_expires_at: tenantInfo.trial_expires_at || null,
        enabledModules,
      }
    })
  } catch (error) {
    return sendAuthServiceError(res, error, 'Login error')
  }
})

// GET /api/auth/me
router.get('/me', authenticateToken, async (req, res) => {
  try {
    if (!req.user.tenant_id) return res.status(400).json({ error: 'Sin tenant' })

    const [result, tenantInfo] = await Promise.all([
      tenantQueryAuthWithRetry(
        req.user.tenant_id,
        // Explicit columns only — this runs on every /auth/me poll (per tab,
        // every few minutes). Avoids loading password_hash and other wide
        // columns into request scope and cuts DB→function transfer.
        `SELECT u.id, u.codigo, u.nombre_completo, u.email, u.rol_id,
                u.es_admin_tenant, u.permisos_override, u.avatar_url, u.estado,
                u.ultimo_acceso, u.zona_horaria, u.tour_completado,
                r.nombre as rol_nombre, r.permisos as rol_permisos
         FROM usuarios u
         LEFT JOIN roles r ON u.rol_id = r.id
         WHERE u.id = $1 AND u.tenant_id = $2`,
        [req.user.id, req.user.tenant_id]
      ),
      req.user.tenant_id ? getTenantInfoSafe(req.user.tenant_id) : Promise.resolve({}),
    ])

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' })
    }

    const user = result.rows[0]
    const permisos = getSafePermisos(user)
    const modules = await getPlanModulesSafe(req.user.tenant_id)
    const enabledModules = await getEnabledModulesSafe(req.user.tenant_id, modules)

    res.json({
      id: user.id,
      codigo: user.codigo,
      nombre_completo: user.nombre_completo,
      email: user.email,
      rol_id: user.rol_id,
      rol_nombre: user.rol_nombre,
      es_admin_tenant: user.es_admin_tenant === true,
      permisos,
      avatar_url: user.avatar_url,
      estado: user.estado,
      ultimo_acceso: user.ultimo_acceso,
      zona_horaria: user.zona_horaria || tenantInfo.zona_horaria || 'America/Mexico_City',
      tour_completado: user.tour_completado || false,
      tenant_status: tenantInfo.status || req.user.tenant_status,
      tenant_name: tenantInfo.legal_name || '',
      tenant_contact_email: tenantInfo.contact_email || user.email,
      subscription_expires_at: tenantInfo.subscription_expires_at || null,
      trial_expires_at: tenantInfo.trial_expires_at || null,
      enabledModules,
    })
  } catch (error) {
    return sendAuthServiceError(res, error, 'Auth/me error')
  }
})

// POST /api/auth/change-password
router.post('/change-password', authenticateToken, async (req, res) => {
  try {
    const { current_password, new_password } = req.body
    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'Contraseña actual y nueva son requeridas' })
    }
    if (new_password.length < 8) {
      return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres' })
    }

    if (!req.user.tenant_id) return res.status(400).json({ error: 'Sin tenant' })

    const userRes = await queryAuthWithRetry(
      'SELECT password_hash FROM usuarios WHERE id = $1 AND tenant_id = $2',
      [req.user.id, req.user.tenant_id]
    )
    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' })
    }

    const valid = await comparePasswordSafe(current_password, userRes.rows[0].password_hash)
    if (!valid) {
      return res.status(401).json({ error: 'Contraseña actual incorrecta' })
    }

    const newHash = await bcrypt.hash(new_password, 12)
    await queryAuthWithRetry(
      'UPDATE usuarios SET password_hash = $1, password_changed_at = CURRENT_TIMESTAMP WHERE id = $2 AND tenant_id = $3',
      [newHash, req.user.id, req.user.tenant_id]
    )
    await auditLog(req, 'CHANGE_PASSWORD', 'usuario', req.user.id, null)
    res.json({ success: true })
  } catch (error) {
    return sendAuthServiceError(res, error, 'Change password error', 'Error al cambiar contraseña')
  }
})

// PUT /api/auth/preferences
router.put('/preferences', authenticateToken, async (req, res) => {
  try {
    if (!req.user.tenant_id) return res.status(400).json({ error: 'Sin tenant' })

    const { zona_horaria } = req.body
    if (!zona_horaria || typeof zona_horaria !== 'string') {
      return res.status(400).json({ error: 'zona_horaria es requerida' })
    }
    // Validate timezone by trying to format with it
    try {
      new Intl.DateTimeFormat('en-CA', { timeZone: zona_horaria }).format(new Date())
    } catch {
      return res.status(400).json({ error: 'Zona horaria inválida' })
    }
    await query(
      'UPDATE usuarios SET zona_horaria = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND tenant_id = $3',
      [zona_horaria, req.user.id, req.user.tenant_id]
    )
    res.json({ success: true, zona_horaria })
  } catch (error) {
    console.error('Preferences error:', error)
    res.status(500).json({ error: 'Error actualizando preferencias' })
  }
})

// PUT /api/auth/profile
router.put('/profile', authenticateToken, async (req, res) => {
  try {
    if (!req.user.tenant_id) return res.status(400).json({ error: 'Sin tenant' })

    const { nombre, apellido } = req.body
    const safeNombre = String(nombre || '').trim()
    const safeApellido = String(apellido || '').trim()
    const nombreCompleto = [safeNombre, safeApellido].filter(Boolean).join(' ').trim()

    if (!safeNombre || !safeApellido) {
      return res.status(400).json({ error: 'Nombre y apellido son requeridos' })
    }

    const result = await query(
      `UPDATE usuarios
       SET nombre_completo = $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND tenant_id = $3
       RETURNING id, codigo, nombre_completo, email, rol_id, estado, avatar_url, zona_horaria`,
      [nombreCompleto, req.user.id, req.user.tenant_id]
    )

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' })
    }

    await auditLog(req, 'UPDATE_PROFILE', 'usuario', req.user.id, { nombre_completo: nombreCompleto })
    res.json({ success: true, user: result.rows[0] })
  } catch (error) {
    console.error('Profile update error:', error)
    res.status(500).json({ error: 'Error actualizando perfil' })
  }
})

// GET /api/auth/plan-info — plan details + guide usage for current tenant
router.get('/plan-info', authenticateToken, async (req, res) => {
  if (!req.user.tenant_id) return res.status(400).json({ error: 'Sin tenant' })
  try {
    const [subRes, guideRes, tenantRes] = await Promise.all([
      query(
        `SELECT p.name, p.code, p.guide_limit, p.surtido_limit, p.inventario_limit,
                p.devoluciones_limit, p.recepcion_limit, p.despacho_limit,
                s.expires_at, s.started_at
         FROM subscriptions s JOIN plans p ON s.plan_id = p.id
         WHERE s.tenant_id = $1 AND s.status = 'active'
         ORDER BY s.started_at DESC LIMIT 1`,
        [req.user.tenant_id]
      ),
      query(
        `SELECT COUNT(*)::int AS count FROM guias
         WHERE tenant_id = $1
           AND timestamp_escaneo >= date_trunc('month', CURRENT_DATE)`,
        [req.user.tenant_id]
      ),
      query(
        `SELECT status, trial_expires_at, subscription_expires_at FROM tenants WHERE id = $1`,
        [req.user.tenant_id]
      ),
    ])
    const plan = subRes.rows[0] || null
    const guidesThisMonth = guideRes.rows[0]?.count ?? 0
    const tenant = tenantRes.rows[0] || {}
    res.json({
      plan_name: plan?.name || null,
      plan_code: plan?.code || null,
      guide_limit: plan?.guide_limit ?? null,
      guides_this_month: guidesThisMonth,
      surtido_limit: plan?.surtido_limit ?? null,
      inventario_limit: plan?.inventario_limit ?? null,
      devoluciones_limit: plan?.devoluciones_limit ?? null,
      recepcion_limit: plan?.recepcion_limit ?? null,
      despacho_limit: plan?.despacho_limit ?? null,
      expires_at: plan?.expires_at || tenant.subscription_expires_at || null,
      trial_expires_at: tenant.trial_expires_at || req.user.trial_expires_at || null,
      tenant_status: tenant.status || req.user.tenant_status,
    })
  } catch (error) {
    console.error('Plan info error:', error)
    res.status(500).json({ error: 'Error interno' })
  }
})

// PUT /api/auth/tour-complete
router.put('/tour-complete', authenticateToken, async (req, res) => {
  try {
    if (!req.user.tenant_id) return res.status(400).json({ error: 'Sin tenant' })
    await query(
      'UPDATE usuarios SET tour_completado = true, tour_completado_at = CURRENT_TIMESTAMP WHERE id = $1 AND tenant_id = $2',
      [req.user.id, req.user.tenant_id]
    )
    res.json({ success: true })
  } catch (error) {
    console.error('Tour complete error:', error)
    res.status(500).json({ error: 'Error interno del servidor' })
  }
})

// GET /api/auth/session-status
// Heartbeat and eviction status of this device's session. Never fails the caller: any
// error reads as "ok" so a database hiccup cannot sign people out.
router.get('/session-status', authenticateToken, async (req, res) => {
  res.set('Cache-Control', 'no-store')
  if (sessionMode() === 'off' || !req.user.jti) return res.json({ state: 'ok', secondsLeft: null, shared: false })
  try {
    const status = await getSessionStatus(query, req.user.jti, { exempt: isExemptFromSingleSession(req.user) })
    // observe mode only records: the app must not show reminders.
    res.json(sessionMode() === 'observe' ? { ...status, shared: false } : status)
  } catch (error) {
    console.error('[auth] session-status failed:', error.message)
    res.json({ state: 'ok', secondsLeft: null, shared: false })
  }
})

// POST /api/auth/logout
router.post('/logout', authenticateToken, async (req, res) => {
  try {
    // Blacklist the token if it has a JTI
    forgetAuthEntries({ jti: req.user.jti, userId: req.user.id, tenantId: req.user.tenant_id })
    if (req.user.jti) {
      const expiresAt = new Date(req.user.exp * 1000)
      await query(
        'INSERT INTO token_blacklist (token_jti, user_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT (token_jti) DO NOTHING',
        [req.user.jti, req.user.id, expiresAt]
      )
    }
    if (req.user.jti) await endSession(query, req.user.jti).catch(() => {})
    // Cleanup expired tokens opportunistically (1 in 10 chance)
    if (Math.random() < 0.1) {
      query('DELETE FROM token_blacklist WHERE expires_at < CURRENT_TIMESTAMP').catch(() => {})
    }
    await auditLog(req, 'LOGOUT', 'usuario', req.user.id, null)
    res.json({ success: true, message: 'Sesión cerrada' })
  } catch (error) {
    console.error('Logout error:', error)
    res.json({ success: true, message: 'Sesión cerrada' })
  }
})

export default router
