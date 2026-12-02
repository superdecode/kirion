import { Router } from 'express'
import crypto from 'crypto'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import env from '../../config/env.js'
import { query, getClient } from '../../config/database.js'
import { provisionTenant } from '../../services/provisioningService.js'
import { endOfDayInTimezone } from '../../shared/utils/timezone.js'
import { dateInTZ } from '../../shared/utils/dateUtils.js'
import { ALL_MODULE_CODES, FULL_ACCESS_PERMISSIONS } from '../../shared/constants/moduleCatalog.js'

const router = Router()

// ── Super Admin Auth ───────────────────────────────────────────────────────────

function authenticateAdmin(req, res, next) {
  const authHeader = req.headers['authorization']
  const token = authHeader && authHeader.split(' ')[1]
  if (!token) return res.status(401).json({ error: 'Token requerido' })

  try {
    const decoded = jwt.verify(token, env.JWT_ADMIN_SECRET)
    req.admin = decoded
    next()
  } catch {
    return res.status(401).json({ error: 'Token invalido' })
  }
}

async function adminAudit(adminId, action, entityType, entityId, details) {
  try {
    await query(
      `INSERT INTO system_audit_log (actor_type, actor_id, action, entity_type, entity_id, details)
       VALUES ('super_admin',$1,$2,$3,$4,$5)`,
      [adminId, action, entityType, entityId ? String(entityId) : null, details ? JSON.stringify(details) : null]
    )
  } catch (_) { /* non-blocking */ }
}

function normalizeSlug(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

// zona_horaria is interpolated into SQL as `AT TIME ZONE '${tz}'` in dateUtils (RLS is
// inert under the current role, so nothing else guards it). The tenant self-service path
// already validates via Intl; mirror that here so a super-admin can't store a value that
// breaks out of the string literal. Returns true only for IANA zones Intl accepts.
function isValidTimezone(tz) {
  if (!tz || typeof tz !== 'string') return false
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date())
    return true
  } catch {
    return false
  }
}

function buildSubscriptionTypeAndPrice(plan, subscriptionType) {
  const type = subscriptionType === 'annual' ? 'annual' : 'monthly'
  const price_amount = type === 'annual'
    ? (plan.price_annual ?? (plan.price_amount != null ? Number(plan.price_amount) * 12 : null))
    : (plan.price_amount ?? null)
  return {
    subscription_type: type,
    price_amount,
    price_currency: plan.price_currency || 'USD',
  }
}

function parsePositiveInt(value, fallback, max = 500) {
  const parsed = parseInt(value, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, max)
}

// POST /api/admin/auth/login
router.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body
    if (!email || !password) return res.status(400).json({ error: 'Email y contraseña requeridos' })

    const result = await query(
      'SELECT * FROM super_admins WHERE email = $1 AND is_active = true LIMIT 1',
      [email.toLowerCase().trim()]
    )
    if (result.rows.length === 0) return res.status(401).json({ error: 'Credenciales invalidas' })

    const admin = result.rows[0]
    const valid = await bcrypt.compare(password, admin.password_hash)
    if (!valid) return res.status(401).json({ error: 'Credenciales invalidas' })

    await query('UPDATE super_admins SET last_login_at = now() WHERE id = $1', [admin.id])

    const token = jwt.sign(
      { id: admin.id, email: admin.email, name: admin.name, role: 'super_admin' },
      env.JWT_ADMIN_SECRET,
      { expiresIn: '12h' }
    )

    res.json({ success: true, token, admin: { id: admin.id, email: admin.email, name: admin.name } })
  } catch (err) {
    console.error('[admin/auth/login]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/auth/change-password
router.post('/auth/change-password', authenticateAdmin, async (req, res) => {
  try {
    const { current_password, new_password } = req.body
    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'current_password y new_password son requeridos' })
    }
    if (new_password.length < 8) {
      return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' })
    }
    const result = await query('SELECT * FROM super_admins WHERE id = $1 AND is_active = true LIMIT 1', [req.admin.id])
    if (result.rows.length === 0) return res.status(404).json({ error: 'Admin no encontrado' })
    const admin = result.rows[0]
    const valid = await bcrypt.compare(current_password, admin.password_hash)
    if (!valid) return res.status(401).json({ error: 'Contraseña actual incorrecta' })
    const newHash = await bcrypt.hash(new_password, 12)
    await query('UPDATE super_admins SET password_hash = $1 WHERE id = $2', [newHash, req.admin.id])
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/auth/change-password]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/seed — DEV ONLY: upsert super_admin (creates or updates password)
router.post('/seed', async (req, res) => {
  if (env.NODE_ENV === 'production') {
    return res.status(404).json({ error: 'Not found' })
  }
  try {
    const { email, password, name } = req.body
    if (!email || !password) return res.status(400).json({ error: 'email y password requeridos' })

    const hash = await bcrypt.hash(password, 12)
    const result = await query(
      `INSERT INTO super_admins (email, password_hash, name, is_active)
       VALUES ($1, $2, $3, true)
       ON CONFLICT (email) DO UPDATE
         SET password_hash = EXCLUDED.password_hash, is_active = true
       RETURNING id, email, name, is_active`,
      [email.toLowerCase().trim(), hash, name || 'Super Admin']
    )
    res.json({ success: true, admin: result.rows[0] })
  } catch (err) {
    console.error('[admin/seed]', err)
    res.status(500).json({ error: err.message })
  }
})

// GET /api/admin/debug — DEV ONLY: list super_admin records for diagnosis
router.get('/debug', async (req, res) => {
  if (env.NODE_ENV === 'production') {
    return res.status(404).json({ error: 'Not found' })
  }
  try {
    const result = await query(
      `SELECT id, email, name, is_active, last_login_at,
              left(password_hash, 7) AS hash_prefix,
              length(password_hash) AS hash_len
       FROM super_admins ORDER BY created_at DESC`
    )
    res.json({ success: true, admins: result.rows })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── Signup Requests ────────────────────────────────────────────────────────────

// GET /api/admin/signup-requests?status=pending|approved|rejected (omit for all)
router.get('/signup-requests', authenticateAdmin, async (req, res) => {
  try {
    const { status } = req.query
    const result = status
      ? await query(`SELECT * FROM tenant_signup_requests WHERE status = $1 ORDER BY created_at DESC`, [status])
      : await query(`SELECT * FROM tenant_signup_requests ORDER BY created_at DESC`)
    res.json({ success: true, data: result.rows })
  } catch (err) {
    console.error('[admin/signup-requests]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/signup-requests/:id/approve
router.post('/signup-requests/:id/approve', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const result = await provisionTenant(id, req.admin.id)
    adminAudit(req.admin.id, 'APPROVE_SIGNUP', 'tenant_signup_request', id, { tenant_id: result.tenantId })
    res.json({ success: true, tenant_id: result.tenantId, admin_email: result.adminEmail })
  } catch (err) {
    console.error('[admin/approve]', err)
    res.status(500).json({ error: err.message || 'Error en provisioning' })
  }
})

// POST /api/admin/signup-requests/:id/reject
router.post('/signup-requests/:id/reject', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const { reason } = req.body
    if (!reason) return res.status(400).json({ error: 'Motivo de rechazo requerido' })

    const reqRes = await query('SELECT * FROM tenant_signup_requests WHERE id = $1 LIMIT 1', [id])
    if (reqRes.rows.length === 0) return res.status(404).json({ error: 'Solicitud no encontrada' })
    const request = reqRes.rows[0]
    if (request.status !== 'pending') return res.status(409).json({ error: 'Solicitud ya procesada' })

    await query(
      `UPDATE tenant_signup_requests SET status='rejected', reviewed_by=$1, reviewed_at=now(), rejected_reason=$2
       WHERE id = $3`,
      [req.admin.id, reason, id]
    )

    await query(
      `INSERT INTO notifications_outbox (recipient_email, template_code, payload)
       VALUES ($1,'request_rejected',$2)`,
      [request.contact_email, JSON.stringify({
        contact_name: request.contact_name,
        organization_name: request.organization_name,
        reason,
      })]
    )

    adminAudit(req.admin.id, 'REJECT_SIGNUP', 'tenant_signup_request', id, { reason })
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/reject]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// PATCH /api/admin/signup-requests/:id/status — manual status override for renewals/corrections
router.patch('/signup-requests/:id/status', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const { status, reason } = req.body
    const allowed = ['pending', 'approved', 'rejected']
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Estado invalido. Valores permitidos: ' + allowed.join(', ') })

    const reqRes = await query('SELECT * FROM tenant_signup_requests WHERE id = $1 LIMIT 1', [id])
    if (reqRes.rows.length === 0) return res.status(404).json({ error: 'Solicitud no encontrada' })
    const request = reqRes.rows[0]

    if (request.status === status) return res.status(409).json({ error: 'La solicitud ya tiene ese estado' })
    if (status === 'rejected' && !reason) return res.status(400).json({ error: 'Motivo requerido para rechazar' })

    await query(
      `UPDATE tenant_signup_requests
       SET status=$1, reviewed_by=$2, reviewed_at=now(), rejected_reason=COALESCE($3, rejected_reason)
       WHERE id = $4`,
      [status, req.admin.id, reason || null, id]
    )

    adminAudit(req.admin.id, 'UPDATE_SIGNUP_STATUS', 'tenant_signup_request', id, { from: request.status, to: status })
    res.json({ success: true, status })
  } catch (err) {
    console.error('[admin/signup-requests PATCH status]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// DELETE /api/admin/signup-requests/:id
router.delete('/signup-requests/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const reqRes = await query('SELECT id FROM tenant_signup_requests WHERE id = $1 LIMIT 1', [id])
    if (reqRes.rows.length === 0) return res.status(404).json({ error: 'Solicitud no encontrada' })
    await query('DELETE FROM tenant_signup_requests WHERE id = $1', [id])
    adminAudit(req.admin.id, 'DELETE_SIGNUP_REQUEST', 'tenant_signup_request', id, null)
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/signup-requests DELETE]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// ── Tenants ────────────────────────────────────────────────────────────────────

// GET /api/admin/tenants?status=trial
router.get('/tenants', authenticateAdmin, async (req, res) => {
  try {
    const { status } = req.query
    const base = `
      SELECT t.*, p.name as plan_name,
             (SELECT COUNT(*) FROM usuarios u WHERE u.tenant_id = t.id) as user_count,
             (SELECT MAX(u.ultimo_acceso) FROM usuarios u WHERE u.tenant_id = t.id) as last_access,
             (SELECT COUNT(*) FROM guias g WHERE g.tenant_id = t.id) as guias_count,
             (SELECT COUNT(*) FROM guias g
              WHERE g.tenant_id = t.id
                AND DATE_TRUNC('month', g.created_at) = DATE_TRUNC('month', CURRENT_DATE)) as guias_this_month,
             (SELECT s2.expires_at FROM subscriptions s2
              WHERE s2.tenant_id = t.id AND s2.status = 'active'
                AND (s2.expires_at IS NULL OR s2.expires_at >= now())
              ORDER BY s2.expires_at DESC LIMIT 1) as active_sub_expires_at,
             (SELECT p2.name FROM subscriptions s2
              JOIN plans p2 ON p2.id = s2.plan_id
              WHERE s2.tenant_id = t.id AND s2.status = 'active'
                AND (s2.expires_at IS NULL OR s2.expires_at >= now())
              ORDER BY s2.expires_at DESC LIMIT 1) as active_plan_name,
             (SELECT p2.guide_limit FROM subscriptions s2
              JOIN plans p2 ON p2.id = s2.plan_id
              WHERE s2.tenant_id = t.id AND s2.status = 'active'
                AND (s2.expires_at IS NULL OR s2.expires_at >= now())
              ORDER BY s2.expires_at DESC LIMIT 1) as active_plan_guide_limit
      FROM tenants t
      LEFT JOIN plans p ON t.current_plan_id = p.id
    `
    const result = status
      ? await query(`${base} WHERE t.status = $1 ORDER BY t.created_at DESC`, [status])
      : await query(`${base} ORDER BY t.created_at DESC`)

    res.json({ success: true, data: result.rows })
  } catch (err) {
    console.error('[admin/tenants]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// GET /api/admin/tenants/:id/stats — MUST come before /:id (more specific route first)
router.get('/tenants/:id/stats', authenticateAdmin, async (req, res) => {
  let client
  try {
    const { id } = req.params
    const ok = r => ({ rows: [{ total: 0, recent: 0 }], ...r })
    const safe = (promise) => promise.catch(() => ok({}))

    client = await getClient()

    const totalGuias = await safe(client.query(`SELECT COUNT(*) AS total FROM guias WHERE tenant_id = $1`, [id]))
    const guias30d = await safe(client.query(`SELECT COUNT(*) AS total FROM guias WHERE tenant_id = $1 AND created_at >= now() - INTERVAL '30 days'`, [id]))
    const tarimas = await safe(client.query(`SELECT COUNT(*) AS total FROM tarimas WHERE tenant_id = $1`, [id]))
    const dispatchFolios = await safe(client.query(`SELECT COUNT(*) AS total FROM dispatch_folios WHERE tenant_id = $1`, [id]))
    const dispatchFolios30d = await safe(client.query(`SELECT COUNT(*) AS total FROM dispatch_folios WHERE tenant_id = $1 AND created_at >= now() - INTERVAL '30 days'`, [id]))
    const scanners = await safe(client.query(`SELECT COUNT(*) AS total FROM usuarios_internos WHERE tenant_id = $1 AND activo = true`, [id]))
    const users = await safe(client.query(`SELECT COUNT(*) AS total FROM usuarios WHERE tenant_id = $1`, [id]))
    const inboundOrders = await safe(client.query(`SELECT COUNT(*) AS total FROM inbound_orders WHERE tenant_id = $1`, [id]))
    const inboundOrders30d = await safe(client.query(`SELECT COUNT(*) AS total FROM inbound_orders WHERE tenant_id = $1 AND created_at >= now() - INTERVAL '30 days'`, [id]))
    const pickOrders = await safe(client.query(`SELECT COUNT(*) AS total FROM pick_order_tracking WHERE tenant_id = $1`, [id]))
    const pickOrders30d = await safe(client.query(`SELECT COUNT(*) AS total FROM pick_order_tracking WHERE tenant_id = $1 AND created_at >= now() - INTERVAL '30 days'`, [id]))
    const inventarioScans = await safe(client.query(`SELECT COUNT(*) AS total FROM inv_scans WHERE tenant_id = $1`, [id]))
    const inventarioScans30d = await safe(client.query(`SELECT COUNT(*) AS total FROM inv_scans WHERE tenant_id = $1 AND created_at >= now() - INTERVAL '30 days'`, [id]))
    const devSalidas = await safe(client.query(`SELECT COUNT(*) AS total FROM dev_salidas WHERE tenant_id = $1`, [id]))
    const devSalidas30d = await safe(client.query(`SELECT COUNT(*) AS total FROM dev_salidas WHERE tenant_id = $1 AND created_at >= now() - INTERVAL '30 days'`, [id]))
    const anormalidades = await safe(client.query(`SELECT COUNT(*) AS total FROM anormalidades WHERE tenant_id = $1`, [id]))

    const n = r => Number(r.rows[0]?.total ?? 0)

    // Estimate total rows as proxy for DB weight
    const totalRows = n(totalGuias) + n(tarimas) + n(dispatchFolios) + n(inboundOrders)
      + n(pickOrders) + n(inventarioScans) + n(devSalidas) + n(anormalidades)

    res.json({
      success: true,
      data: {
        // Users
        total_users: n(users),
        active_scanners: n(scanners),
        // DB weight
        total_rows_estimate: totalRows,
        // DropScan
        total_guias: n(totalGuias),
        guias_last_30d: n(guias30d),
        total_tarimas: n(tarimas),
        // Surtido
        total_surtido_ordenes: n(pickOrders),
        surtido_last_30d: n(pickOrders30d),
        // Inventario
        total_inventario_scans: n(inventarioScans),
        inventario_last_30d: n(inventarioScans30d),
        // Devoluciones
        total_devoluciones: n(devSalidas),
        devoluciones_last_30d: n(devSalidas30d),
        // Recepcion
        total_recepcion_ordenes: n(inboundOrders),
        recepcion_last_30d: n(inboundOrders30d),
        // Despacho
        total_folios: n(dispatchFolios),
        despacho_last_30d: n(dispatchFolios30d),
        // Misc
        total_anormalidades: n(anormalidades),
        total_recepcion_scans: Number(0),
      },
    })
  } catch (err) {
    console.error('[admin/tenants/:id/stats]', err.message)
    res.status(500).json({ error: 'Error interno', details: err.message })
  } finally {
    if (client) client.release()
  }
})

// GET /api/admin/tenants/:id
router.get('/tenants/:id', authenticateAdmin, async (req, res) => {
  let client
  try {
    const { id } = req.params
    client = await getClient()
    const tenantRes = await client.query(
      `SELECT t.*, p.name as plan_name,
              (SELECT MAX(u.ultimo_acceso) FROM usuarios u WHERE u.tenant_id = t.id) as last_access
         FROM tenants t
         LEFT JOIN plans p ON t.current_plan_id = p.id
        WHERE t.id = $1`,
      [id]
    )
    const logRes = await client.query('SELECT * FROM provisioning_log WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 50', [id])
    const subRes = await client.query(
      `SELECT s.id, s.code, s.tenant_id, s.plan_id, s.subscription_type, s.price_amount, s.price_currency,
              s.status, s.started_at, s.expires_at, s.payment_reference, s.notes, s.created_at,
              p.name as plan_name, p.code as plan_code, p.duration_days
       FROM subscriptions s
       JOIN plans p ON s.plan_id = p.id
       WHERE s.tenant_id = $1
       ORDER BY s.expires_at DESC NULLS LAST, s.created_at DESC`,
      [id]
    )
    if (tenantRes.rows.length === 0) return res.status(404).json({ error: 'Tenant no encontrado' })

    const allSubscriptions = subRes.rows
    const activeSubscriptions = allSubscriptions.filter(s => 
      s.status === 'active' && (s.expires_at === null || new Date(s.expires_at) >= new Date())
    )

    res.json({
      success: true,
      tenant: tenantRes.rows[0],
      provisioning_log: logRes.rows,
      subscriptions: activeSubscriptions,
      subscription_history: allSubscriptions,
      active_subscription: activeSubscriptions[0] || null,
    })
  } catch (err) {
    console.error('[admin/tenants/:id]', err)
    res.status(500).json({ error: 'Error interno' })
  } finally {
    if (client) client.release()
  }
})

// PATCH /api/admin/tenants/:id — update editable tenant fields
router.patch('/tenants/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const { legal_name, contact_email, contact_phone, country, notes, slug, zona_horaria } = req.body

    if (zona_horaria != null && !isValidTimezone(zona_horaria)) {
      return res.status(400).json({ error: 'Zona horaria inválida' })
    }

    // Auto-generate slug from legal_name if slug field sent as empty and legal_name provided
    let finalSlug = slug !== undefined ? (slug || null) : undefined
    if (finalSlug === '' || (finalSlug === undefined && !slug)) finalSlug = null
    if (slug === '' && legal_name) {
      finalSlug = legal_name.toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
    }

    await query(
      `UPDATE tenants SET
         legal_name = COALESCE($1, legal_name),
         contact_email = COALESCE($2, contact_email),
         contact_phone = COALESCE($3, contact_phone),
         country = COALESCE($4, country),
         notes = $5,
         slug = COALESCE($6, slug),
         zona_horaria = COALESCE($7, zona_horaria),
         updated_at = now()
       WHERE id = $8`,
      [legal_name || null, contact_email || null, contact_phone || null, country || null, notes ?? null, finalSlug, zona_horaria || null, id]
    )
    adminAudit(req.admin.id, 'UPDATE_TENANT', 'tenant', id, { legal_name, contact_email, contact_phone, country, slug: finalSlug, zona_horaria })
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/tenants/:id PATCH]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/tenants — create tenant directly without signup flow
router.post('/tenants', authenticateAdmin, async (req, res) => {
  const { legal_name, contact_name, contact_email, contact_phone, country, admin_password, slug, plan_id, subscription_type, started_at, zona_horaria, modules: reqModules } = req.body
  const KNOWN_MODULES = ALL_MODULE_CODES
  const modulesToSeed = Array.isArray(reqModules) && reqModules.length > 0
    ? reqModules.filter(m => KNOWN_MODULES.includes(m))
    : KNOWN_MODULES
  if (!legal_name || !contact_name || !contact_email || !admin_password) {
    return res.status(400).json({ error: 'legal_name, contact_name, contact_email y admin_password son requeridos' })
  }
  if (zona_horaria != null && !isValidTimezone(zona_horaria)) {
    return res.status(400).json({ error: 'Zona horaria inválida' })
  }

  let client
  try {
    client = await getClient()
    await client.query('BEGIN')

    // Generate a stable slug from the provided value or the legal name.
    const baseSlug = normalizeSlug(slug || legal_name)
    if (!baseSlug) {
      await client.query('ROLLBACK')
      return res.status(400).json({ error: 'No se pudo generar un slug valido' })
    }

    // 1. Create tenant. If a concurrent request wins the same slug race, retry with a suffix.
    let tenant = null
    let finalSlug = baseSlug
    let suffix = 1
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const tenantRes = await client.query(
          `INSERT INTO tenants (slug, legal_name, contact_name, contact_email, contact_phone, country, status, current_plan_id, zona_horaria)
           VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8)
           RETURNING *`,
          [finalSlug, legal_name, contact_name, contact_email.toLowerCase().trim(), contact_phone || null, country || null, plan_id || null, zona_horaria || 'America/Mexico_City']
        )
        tenant = tenantRes.rows[0]
        break
      } catch (err) {
        if (err.code === '23505' && String(err.constraint || '').includes('slug')) {
          finalSlug = `${baseSlug}-${suffix++}`
          continue
        }
        throw err
      }
    }
    if (!tenant) {
      throw new Error('No se pudo reservar un slug unico para el tenant')
    }

    // 2. Create subscription if plan provided
    if (plan_id) {
      const planRes = await client.query('SELECT * FROM plans WHERE id = $1', [plan_id])
      if (planRes.rows.length > 0) {
        const plan = planRes.rows[0]

        const start = started_at ? new Date(started_at) : new Date()
        const durationDays = subscription_type === 'annual' ? 365 : (plan.duration_days || 30)
        const rawExpiry = new Date(start)
        rawExpiry.setDate(rawExpiry.getDate() + durationDays)
        const tz = zona_horaria || 'America/Mexico_City'
        const expiresAt = endOfDayInTimezone(rawExpiry, tz)
        const subscriptionMeta = buildSubscriptionTypeAndPrice(plan, subscription_type)
        const subscriptionCode = `SUB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`

        await client.query(
          `INSERT INTO subscriptions (tenant_id, code, plan_id, subscription_type, price_amount, price_currency, status, started_at, expires_at, recorded_by)
           VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9)`,
          [tenant.id, subscriptionCode, plan_id, subscriptionMeta.subscription_type, subscriptionMeta.price_amount, subscriptionMeta.price_currency, start, expiresAt, req.admin.id]
        )
        await client.query(
          `UPDATE tenants SET subscription_expires_at = $1, updated_at = now() WHERE id = $2`,
          [expiresAt, tenant.id]
        )
      }
    }

    // 3. Create Admin role (is_default = true, non-deletable from frontend)
    console.log('[admin/tenants POST] step 3: creating admin role for tenant', tenant.id)
    const rolePermisos = FULL_ACCESS_PERMISSIONS
    const roleRes = await client.query(
      `INSERT INTO roles (tenant_id, nombre, permisos, is_default)
       VALUES ($1, 'Administrador', $2, true)
       ON CONFLICT (tenant_id, nombre) DO UPDATE SET permisos = EXCLUDED.permisos, is_default = true
       RETURNING id`,
      [tenant.id, JSON.stringify(rolePermisos)]
    )
    const roleId = roleRes.rows[0].id
    console.log('[admin/tenants POST] step 3 ok: roleId=%s', roleId)

    // 4. Create admin user — use only base columns, then UPDATE new optional columns defensively
    console.log('[admin/tenants POST] step 4: creating admin user')
    const bcryptMod = await import('bcryptjs')
    const hash = await bcryptMod.default.hash(admin_password, 12)
    const adminCodigo = `ADM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`

    const userRes = await client.query(
      `INSERT INTO usuarios (tenant_id, codigo, email, password_hash, nombre_completo, rol_id, estado)
       VALUES ($1,$2,$3,$4,$5,$6,'ACTIVO')
       ON CONFLICT (tenant_id, email) DO UPDATE SET
         nombre_completo = EXCLUDED.nombre_completo,
         password_hash   = EXCLUDED.password_hash,
         rol_id          = EXCLUDED.rol_id,
         estado          = 'ACTIVO'
       RETURNING id, email`,
      [tenant.id, adminCodigo, contact_email.toLowerCase().trim(), hash, contact_name, roleId]
    )
    const userId = userRes.rows[0].id

    // Set new optional columns defensively — columns added by migrations that may not exist on older DBs
    for (const [col, val] of [['es_admin_tenant', true], ['is_default', true], ['must_change_password', false]]) {
      try {
        await client.query(`UPDATE usuarios SET ${col} = $1 WHERE id = $2`, [val, userId])
      } catch (colErr) {
        console.error('[admin/tenants POST] step 4 optional column %s skipped: %s', col, colErr.message)
      }
    }
    console.log('[admin/tenants POST] step 4 ok: userId=%s', userId)

    // 5. Seed dropscan config — configuraciones table is what the scan UI reads
    console.log('[admin/tenants POST] step 5: seeding configuraciones for tenant', tenant.id)
    const seedConfigs = [
      { tipo: 'empresa', codigo: 'FEDEX', nombre: 'FedEx', config_json: JSON.stringify({ color: '#4d148c' }) },
      { tipo: 'empresa', codigo: 'DHL', nombre: 'DHL', config_json: JSON.stringify({ color: '#ffcc00' }) },
      { tipo: 'empresa', codigo: 'UPS', nombre: 'UPS', config_json: JSON.stringify({ color: '#351c15' }) },
      { tipo: 'canal', codigo: 'PRINCIPAL', nombre: 'Canal Principal', config_json: null },
    ]
    for (const c of seedConfigs) {
      await client.query(
        `INSERT INTO configuraciones (tenant_id, modulo, tipo, codigo, nombre, config_json)
         VALUES ($1,'dropscan',$2,$3,$4,$5)
         ON CONFLICT (tenant_id, modulo, tipo, codigo) DO NOTHING`,
        [tenant.id, c.tipo, c.codigo, c.nombre, c.config_json]
      )
    }
    console.log('[admin/tenants POST] step 5 ok')

    // 5.5. Seed tenant_modules
    for (const code of modulesToSeed) {
      await client.query(
        `INSERT INTO tenant_modules (tenant_id, module_code, enabled, enabled_at, enabled_by, notes)
         VALUES ($1, $2, true, now(), 'admin_api', 'seeded at tenant creation')
         ON CONFLICT (tenant_id, module_code) DO NOTHING`,
        [tenant.id, code]
      )
    }
    console.log('[admin/tenants POST] step 5.5 ok: tenant_modules seeded')

    // 6. Log provisioning
    console.log('[admin/tenants POST] step 6: provisioning log')
    await client.query(
      `INSERT INTO provisioning_log (tenant_id, step, status, created_at)
       VALUES ($1, 'full_provisioning', 'ok', now())`,
      [tenant.id]
    ).catch(e => console.error('[admin/tenants POST] step 6 non-fatal:', e.message))

    // 7. Enqueue welcome email
    console.log('[admin/tenants POST] step 7: enqueue welcome email')
    await client.query(
      `INSERT INTO notifications_outbox (tenant_id, recipient_email, template_code, payload, status, created_at)
       VALUES ($1, $2, 'welcome_email', $3, 'pending', now())`,
      [tenant.id, contact_email.toLowerCase().trim(), JSON.stringify({
        to: contact_email.toLowerCase().trim(),
        tenant_name: legal_name,
        admin_name: contact_name,
        login_url: `https://${finalSlug}.${env.TENANT_BASE_DOMAIN}/login`,
      })]
    ).catch(e => console.error('[admin/tenants POST] step 7 non-fatal:', e.message))

    await client.query('COMMIT')
    console.log('[admin/tenants POST] COMMIT ok — tenant_id=%s slug=%s', tenant.id, finalSlug)
    adminAudit(req.admin.id, 'CREATE_TENANT_DIRECT', 'tenant', tenant.id, { legal_name, contact_email, plan_id })
    res.status(201).json({ success: true, tenant_id: tenant.id, slug: finalSlug, admin_email: userRes.rows[0].email })
  } catch (err) {
    if (client) {
      try { await client.query('ROLLBACK') } catch (_) {}
    }
    console.error('[admin/tenants POST] FAILED at step — code=%s constraint=%s table=%s column=%s detail=%s message=%s',
      err.code, err.constraint, err.table, err.column, err.detail, err.message)

    if (err.code === '23505') {
      let message = 'Error de duplicado: ' + (err.constraint || err.detail || 'violacion de unicidad')
      if (err.constraint?.includes('tenants_slug')) message = 'El slug ya existe'
      else if (err.constraint?.includes('usuarios_tenant_id_email') || err.constraint?.includes('usuarios_tenant_email')) message = 'El email del administrador ya esta en uso'
      else if (err.constraint?.includes('usuarios_tenant_id_codigo') || err.constraint?.includes('usuarios_tenant_codigo')) message = 'El codigo del administrador ya esta en uso'
      else if (err.constraint?.includes('roles_tenant_id_nombre') || err.constraint?.includes('roles_tenant_nombre')) message = 'El rol Administrador ya existe para este tenant'
      return res.status(409).json({ error: message })
    }

    if (err.code === '42703') {
      console.error('[admin/tenants POST] Column not found — check migrations:', err.message)
      return res.status(500).json({ error: 'Error de esquema: columna faltante. Contactar soporte.' })
    }

    res.status(500).json({ error: err.message || 'Error al crear tenant' })
  } finally {
    if (client) client.release()
  }
})

// POST /api/admin/tenants/:id/suspend
router.post('/tenants/:id/suspend', authenticateAdmin, async (req, res) => {
  try {
    await query(`UPDATE tenants SET status = 'suspended', updated_at = now() WHERE id = $1`, [req.params.id])
    adminAudit(req.admin.id, 'SUSPEND_TENANT', 'tenant', req.params.id, null)
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/tenants/:id/reactivate
router.post('/tenants/:id/reactivate', authenticateAdmin, async (req, res) => {
  try {
    await query(`UPDATE tenants SET status = 'active', updated_at = now() WHERE id = $1`, [req.params.id])
    adminAudit(req.admin.id, 'REACTIVATE_TENANT', 'tenant', req.params.id, null)
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/tenants/:id/reset-password — reset tenant admin password
router.post('/tenants/:id/reset-password', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$'
    let pwd = ''
    for (let i = 0; i < 12; i++) pwd += chars[Math.floor(Math.random() * chars.length)]

    const bcrypt = await import('bcryptjs')
    const hash = await bcrypt.default.hash(pwd, 12)

    // Find tenant admin user (es_admin_tenant or first admin role user)
    const userRes = await query(
      `SELECT u.id, u.email, u.nombre_completo FROM usuarios u
       WHERE u.tenant_id = $1 AND u.es_admin_tenant = true LIMIT 1`,
      [id]
    )
    if (userRes.rows.length === 0) return res.status(404).json({ error: 'No se encontro usuario admin del tenant' })
    const user = userRes.rows[0]

    await query(
      `UPDATE usuarios
       SET password_hash = $1,
           force_password_change = true,
           must_change_password = true,
           updated_at = now()
       WHERE id = $2`,
      [hash, user.id]
    )

    // Notify via email
    const tenantRes = await query('SELECT legal_name FROM tenants WHERE id = $1', [id])
    await query(
      `INSERT INTO notifications_outbox (tenant_id, recipient_email, template_code, payload)
       VALUES ($1,$2,'password_reset',$3)`,
      [id, user.email, JSON.stringify({ contact_name: user.nombre_completo, tenant_name: tenantRes.rows[0]?.legal_name })]
    )

    adminAudit(req.admin.id, 'RESET_PASSWORD', 'usuario', user.id, { tenant_id: id })
    res.json({ success: true, email: user.email })
  } catch (err) {
    console.error('[admin/reset-password]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// DELETE /api/admin/tenants/:id — delete tenant and all data (requires confirm_name in body)
router.delete('/tenants/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const { confirm_name } = req.body
    if (!confirm_name) return res.status(400).json({ error: 'confirm_name requerido' })

    const tenantRes = await query('SELECT * FROM tenants WHERE id = $1', [id])
    if (tenantRes.rows.length === 0) return res.status(404).json({ error: 'Tenant no encontrado' })
    const tenant = tenantRes.rows[0]

    if (confirm_name.trim() !== tenant.legal_name.trim()) {
      return res.status(400).json({ error: 'El nombre de confirmacion no coincide' })
    }

    // Cascade delete in FK-safe order (leaf tables first, then parents)
    // Audit
    await query(`DELETE FROM audit_log WHERE tenant_id = $1`, [id]).catch(() => {})
    // Anormalidades (children before parent)
    await query(`DELETE FROM anormalidades_historial WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM anormalidades_mejoras_vinculos WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM anormalidades_mejoras WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM anormalidades WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM anormalidades_codigos WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM anormalidades_config WHERE tenant_id = $1`, [id]).catch(() => {})
    // Despacho (scans → folio_orders → folios → catalogs)
    await query(`DELETE FROM dispatch_order_scans WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dispatch_folio_orders WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dispatch_folios WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dispatch_conductores WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dispatch_unidades WHERE tenant_id = $1`, [id]).catch(() => {})
    // Recepción (children before inbound_orders)
    await query(`DELETE FROM inbound_scan_events WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM inbound_validation_sessions WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM inbound_novedades WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM inbound_lines WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM inbound_orders WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM inbound_novedad_tipos WHERE tenant_id = $1`, [id]).catch(() => {})
    // Devoluciones (deep children first)
    await query(`DELETE FROM dev_item_fotos WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_item_skus WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_salida_items WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_movimientos WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_items WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_salidas WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_sesiones WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_ajustes WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_inventario WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM dev_ubicaciones WHERE tenant_id = $1`, [id]).catch(() => {})
    // Rastreo
    await query(`DELETE FROM rastreo_historial WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM rastreo_cajas WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM rastreo_ordenes WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM rastreo_causa_tipos WHERE tenant_id = $1`, [id]).catch(() => {})
    // WMS picks
    await query(`DELETE FROM pick_box_status WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM pick_events WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM pick_sessions WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM inv_scans WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM inv_sessions WHERE tenant_id = $1`, [id]).catch(() => {})
    // Despues de inv_sessions y antes de usuarios: referencia a ambos lados.
    await query(`DELETE FROM import_batches WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM pick_order_tracking WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM pick_surtidores WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM pick_manual_reasons WHERE tenant_id = $1`, [id]).catch(() => {})
    // Old inventory
    await query(`DELETE FROM inventory_sessions WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM inventory_scans WHERE tenant_id = $1`, [id]).catch(() => {})
    // DropScan — folios_entrega before tarimas
    await query(`DELETE FROM folios_entrega_log WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM folios_entrega_tarimas WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM folios_entrega WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM guias WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM sesiones_escaneo WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM alertas_duplicados WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM tarimas WHERE tenant_id = $1`, [id]).catch(() => {})
    // Config/credentials
    await query(`DELETE FROM tenant_modules WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM wms_credentials WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM wms_cache WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM wms_config WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM configuraciones WHERE tenant_id = $1`, [id]).catch(() => {})
    // Users and auth
    await query(`DELETE FROM logs_usuarios_internos WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM usuarios_internos WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM token_blacklist WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM notifications_outbox WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM system_error_events WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM tenant_signup_requests WHERE resulting_tenant_id = $1`, [id]).catch(() => {})
    await query(`UPDATE tenant_signup_requests SET resulting_tenant_id = NULL WHERE resulting_tenant_id = $1`, [id]).catch(() => {})
    // Top-level tenant tables
    await query(`DELETE FROM subscriptions WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM provisioning_log WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM roles WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM usuarios WHERE tenant_id = $1`, [id]).catch(() => {})
    await query(`DELETE FROM tenants WHERE id = $1`, [id])

    adminAudit(req.admin.id, 'DELETE_TENANT', 'tenant', id, { legal_name: tenant.legal_name, deleted_at: new Date().toISOString() })
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/tenants DELETE]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// ── Subscriptions ──────────────────────────────────────────────────────────────

// GET /api/admin/plans — all plans (active + inactive) for management
router.get('/plans', authenticateAdmin, async (req, res) => {
  try {
    const activeOnly = req.query.active_only === 'true'
    let result
    try {
      // Prefer ordering by display_order (added in migration 026)
      const sql = activeOnly
        ? 'SELECT * FROM plans WHERE is_active = true ORDER BY display_order ASC NULLS LAST, price_amount ASC'
        : 'SELECT * FROM plans ORDER BY display_order ASC NULLS LAST, price_amount ASC'
      result = await query(sql)
    } catch {
      // Fallback: display_order column may not exist yet (migration 026 pending)
      const sql = activeOnly
        ? 'SELECT * FROM plans WHERE is_active = true ORDER BY price_amount ASC'
        : 'SELECT * FROM plans ORDER BY price_amount ASC'
      result = await query(sql)
    }
    res.json({ success: true, data: result.rows })
  } catch (err) {
    console.error('[admin/plans GET]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/plans — create plan
router.post('/plans', authenticateAdmin, async (req, res) => {
  try {
    const { code, name, description, guide_limit, warehouse_count, price_amount, price_annual, price_currency, modules, is_active, is_visible, display_order, surtido_limit, inventario_limit, devoluciones_limit, recepcion_limit, despacho_limit } = req.body
    if (!name || price_amount === undefined) return res.status(400).json({ error: 'name y price_amount son requeridos' })
    const safeCode = code || name.toLowerCase().replace(/[^a-z0-9]/g, '_')
    const result = await query(
      `INSERT INTO plans (code, name, description, guide_limit, warehouse_count, price_amount, price_annual, price_currency, modules, is_active, is_visible, display_order, surtido_limit, inventario_limit, devoluciones_limit, recepcion_limit, despacho_limit)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [safeCode, name, description || null, guide_limit ?? null, warehouse_count || 1,
       price_amount, price_annual ?? null, price_currency || 'USD',
       JSON.stringify(Array.isArray(modules) && modules.length > 0 ? modules : ALL_MODULE_CODES), is_active !== false, is_visible !== false, display_order || 0,
       surtido_limit ?? null, inventario_limit ?? null, devoluciones_limit ?? null,
       recepcion_limit ?? null, despacho_limit ?? null]
    )
    adminAudit(req.admin.id, 'CREATE_PLAN', 'plan', result.rows[0].id, { name })
    res.status(201).json({ success: true, data: result.rows[0] })
  } catch (err) {
    console.error('[admin/plans POST]', err)
    res.status(500).json({ error: err.code === '23505' ? 'Ya existe un plan con ese codigo' : 'Error interno' })
  }
})

// PUT /api/admin/plans/:id — update plan
router.put('/plans/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const { name, description, guide_limit, warehouse_count, price_amount, price_annual, price_currency, modules, is_active, is_visible, display_order, surtido_limit, inventario_limit, devoluciones_limit, recepcion_limit, despacho_limit } = req.body
    await query(
      `UPDATE plans SET
         name = COALESCE($1, name),
         description = $2,
         guide_limit = $3,
         warehouse_count = COALESCE($4, warehouse_count),
         price_amount = COALESCE($5, price_amount),
         price_annual = $6,
         price_currency = COALESCE($7, price_currency),
         modules = COALESCE($8, modules),
         is_active = COALESCE($9, is_active),
         is_visible = COALESCE($10, is_visible),
         display_order = COALESCE($11, display_order),
         surtido_limit = $13,
         inventario_limit = $14,
         devoluciones_limit = $15,
         recepcion_limit = $16,
         despacho_limit = $17,
         updated_at = now()
       WHERE id = $12`,
      [name, description ?? null, guide_limit ?? null, warehouse_count, price_amount, price_annual ?? null,
       price_currency, modules ? JSON.stringify(modules) : null, is_active, is_visible, display_order, id,
       surtido_limit ?? null, inventario_limit ?? null, devoluciones_limit ?? null,
       recepcion_limit ?? null, despacho_limit ?? null]
    )
    adminAudit(req.admin.id, 'UPDATE_PLAN', 'plan', id, { name })
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/plans PUT]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// DELETE /api/admin/plans/:id — delete plan (only if no active subscriptions)
router.delete('/plans/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const active = await query(`SELECT COUNT(*) AS n FROM subscriptions WHERE plan_id = $1 AND status = 'active'`, [id])
    if (Number(active.rows[0].n) > 0) {
      return res.status(409).json({ error: 'No se puede eliminar: el plan tiene suscripciones activas' })
    }
    await query('DELETE FROM plans WHERE id = $1', [id])
    adminAudit(req.admin.id, 'DELETE_PLAN', 'plan', id, null)
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: 'Error interno' })
  }
})

// GET /api/admin/subscriptions — list all subscriptions across all tenants
router.get('/subscriptions', authenticateAdmin, async (req, res) => {
  try {
    const { status, tenant_id, plan_id, date_from, date_to } = req.query

    const params = []
    const where = []
    let pc = 1

    if (status) { where.push(`s.status = $${pc}`); params.push(status); pc++ }
    if (tenant_id) { where.push(`s.tenant_id = $${pc}`); params.push(tenant_id); pc++ }
    if (plan_id) { where.push(`s.plan_id = $${pc}`); params.push(plan_id); pc++ }
    if (date_from) { where.push(`s.started_at >= $${pc}`); params.push(date_from); pc++ }
    if (date_to) { where.push(`s.expires_at <= $${pc}`); params.push(date_to); pc++ }

    const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : ''

    const result = await query(
      `SELECT
         s.id,
         s.code,
         s.tenant_id,
         t.legal_name,
         t.slug,
         p.id as plan_id,
         p.name as plan_name,
         p.price_amount,
         p.price_currency,
         p.price_annual,
         s.subscription_type,
         s.price_amount as subscription_price_amount,
         s.price_currency as subscription_price_currency,
         s.status,
         s.started_at,
         s.expires_at,
         s.payment_reference,
         s.notes,
         s.created_at,
         CASE
           WHEN s.subscription_type = 'annual' THEN 'anual'
           WHEN s.subscription_type = 'monthly' THEN 'mensual'
           WHEN (s.expires_at - s.started_at) > INTERVAL '180 days' THEN 'anual'
           ELSE 'mensual'
         END as subscription_kind
       FROM subscriptions s
       JOIN tenants t ON s.tenant_id = t.id
       JOIN plans p ON s.plan_id = p.id
       ${whereClause}
       ORDER BY s.created_at DESC`,
      params
    )

    res.json({ success: true, data: result.rows })
  } catch (err) {
    console.error('[admin/subscriptions GET]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// PATCH /api/admin/subscriptions/:id — edit subscription
router.patch('/subscriptions/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const { plan_id, subscription_type, expires_at, status, price_amount } = req.body

    const subRes = await query('SELECT tenant_id, status FROM subscriptions WHERE id = $1', [id])
    if (subRes.rows.length === 0) return res.status(404).json({ error: 'Suscripcion no encontrada' })

    const tenantId = subRes.rows[0].tenant_id
    const currentStatus = subRes.rows[0].status
    const tenantTzRes = await query('SELECT zona_horaria FROM tenants WHERE id = $1', [tenantId])
    const tz = tenantTzRes.rows[0]?.zona_horaria || 'America/Mexico_City'

    // Always compute end-of-day in tenant timezone using only the date portion.
    // Ignoring any time component sent by the frontend avoids UTC passthrough bugs.
    let expiresAtUtc = undefined
    if (expires_at !== undefined && expires_at !== null) {
      const dateOnly = String(expires_at).slice(0, 10)
      expiresAtUtc = endOfDayInTimezone(dateOnly, tz)
    }

    await query(
      `UPDATE subscriptions SET
         plan_id = COALESCE($1, plan_id),
         subscription_type = COALESCE($2, subscription_type),
         expires_at = COALESCE($3, expires_at),
         status = COALESCE($4, status),
         price_amount = COALESCE($5, price_amount)
       WHERE id = $6`,
      [plan_id || null, subscription_type || null, expiresAtUtc || null, status || null,
       price_amount != null ? parseFloat(price_amount) : null, id]
    )

    // Update tenant's expires_at whenever the new/current status is active and a date was provided.
    const effectiveStatus = status || currentStatus
    if (expiresAtUtc && effectiveStatus === 'active') {
      await query(
        `UPDATE tenants SET subscription_expires_at = $1, status = 'active', updated_at = now() WHERE id = $2`,
        [expiresAtUtc, tenantId]
      )
    }

    adminAudit(req.admin.id, 'EDIT_SUBSCRIPTION', 'subscription', id, { plan_id, expires_at: expiresAtUtc, status })
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/subscriptions PATCH]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// DELETE /api/admin/subscriptions/:id
router.delete('/subscriptions/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const subRes = await query('SELECT id FROM subscriptions WHERE id = $1', [id])
    if (subRes.rows.length === 0) return res.status(404).json({ error: 'Suscripcion no encontrada' })
    await query('DELETE FROM subscriptions WHERE id = $1', [id])
    adminAudit(req.admin.id, 'DELETE_SUBSCRIPTION', 'subscription', id, null)
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/subscriptions DELETE]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/tenants/:id/subscriptions
router.post('/tenants/:id/subscriptions', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const { plan_id, expires_at, payment_reference, notes, started_at } = req.body

    if (!plan_id || !expires_at) {
      return res.status(400).json({ error: 'plan_id y expires_at son requeridos' })
    }

    // Resolve tenant timezone
    const tenantTzRes = await query('SELECT zona_horaria FROM tenants WHERE id = $1', [id])
    const tz = tenantTzRes.rows[0]?.zona_horaria || 'America/Mexico_City'
    const planRes = await query('SELECT * FROM plans WHERE id = $1', [plan_id])
    if (planRes.rows.length === 0) {
      return res.status(404).json({ error: 'Plan no encontrado' })
    }
    const plan = planRes.rows[0]
    const subscriptionType = plan.duration_days && plan.duration_days >= 180 ? 'annual' : 'monthly'
    const subscriptionMeta = buildSubscriptionTypeAndPrice(plan, subscriptionType)
    const expiresAtUtc = endOfDayInTimezone(expires_at, tz)
    const subscriptionCode = `SUB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`

    // Expire any current active subscriptions for this tenant
    await query(
      `UPDATE subscriptions SET status = 'expired' WHERE tenant_id = $1 AND status = 'active'`,
      [id]
    )

    const subRes = await query(
      `INSERT INTO subscriptions (tenant_id, code, plan_id, subscription_type, price_amount, price_currency, status, started_at, expires_at, payment_reference, notes, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9,$10,$11) RETURNING id, code`,
      [
        id,
        subscriptionCode,
        plan_id,
        subscriptionMeta.subscription_type,
        subscriptionMeta.price_amount,
        subscriptionMeta.price_currency,
        started_at || new Date(),
        expiresAtUtc,
        payment_reference || null,
        notes || null,
        req.admin.id,
      ]
    )

    await query(
      `UPDATE tenants SET status = 'active', subscription_expires_at = $1, current_plan_id = $2, updated_at = now()
       WHERE id = $3`,
      [expiresAtUtc, plan_id, id]
    )

    // Notify tenant
    const tenantRes = await query('SELECT contact_name, contact_email FROM tenants WHERE id = $1', [id])
    if (tenantRes.rows.length > 0) {
      const t = tenantRes.rows[0]
      const formattedExpiry = new Intl.DateTimeFormat('es-MX', {
        timeZone: tz, day: '2-digit', month: 'long', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      }).format(expiresAtUtc)
      await query(
        `INSERT INTO notifications_outbox (tenant_id, recipient_email, template_code, payload)
         VALUES ($1,$2,'subscription_activated',$3)`,
        [id, t.contact_email, JSON.stringify({
          contact_name: t.contact_name,
          expires_at: formattedExpiry,
          timezone: tz,
        })]
      )
    }

    adminAudit(req.admin.id, 'ADD_SUBSCRIPTION', 'tenant', id, { plan_id, expires_at: expiresAtUtc, payment_reference })
    res.json({ success: true, subscription_id: subRes.rows[0].id, subscription_code: subRes.rows[0].code, expires_at: expiresAtUtc, timezone: tz })
  } catch (err) {
    console.error('[admin/subscriptions]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// ── Dashboard ──────────────────────────────────────────────────────────────────

// GET /api/admin/dashboard
router.get('/dashboard', authenticateAdmin, async (_req, res) => {
  let client
  try {
    client = await getClient()
    const counts = await client.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'trial')          as trial,
        COUNT(*) FILTER (WHERE status = 'active')         as active,
        COUNT(*) FILTER (WHERE status = 'trial_expired')  as trial_expired,
        COUNT(*) FILTER (WHERE status = 'expired')        as expired,
        COUNT(*) FILTER (WHERE status = 'suspended')      as suspended,
        COUNT(*)                                           as total
      FROM tenants
    `)
    const recent = await client.query(`SELECT * FROM tenant_signup_requests WHERE status = 'pending' ORDER BY created_at DESC LIMIT 10`)
    const conversions = await client.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'active')  as converted,
        COUNT(*) FILTER (WHERE status IN ('trial_expired','expired')) as not_converted
      FROM tenants
      WHERE created_at >= now() - INTERVAL '30 days'
    `)
    const deliverability = await client.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'failed')::int AS critical,
        COUNT(*) FILTER (WHERE status = 'pending' AND attempts > 0)::int AS warnings,
        MAX(COALESCE(sent_at, created_at)) AS latest_at
      FROM notifications_outbox
      WHERE COALESCE(sent_at, created_at) >= now() - INTERVAL '72 hours'
        AND status IN ('failed', 'pending')
    `)

    const deliverabilityRow = deliverability.rows[0] || {}
    const critical = Number(deliverabilityRow.critical ?? 0)
    const warnings = Number(deliverabilityRow.warnings ?? 0)

    res.json({
      success: true,
      stats: counts.rows[0],
      pending_requests: recent.rows,
      last_30d_conversion: conversions.rows[0],
      deliverability: {
        critical,
        warnings,
        latest_at: deliverabilityRow.latest_at || null,
        has_alert: critical > 0 || warnings > 0,
      },
    })
  } catch (err) {
    console.error('[admin/dashboard]', err)
    res.status(500).json({ error: 'Error interno' })
  } finally {
    if (client) client.release()
  }
})

// GET /api/admin/usage-stats — real usage stats across all tenants
router.get('/usage-stats', authenticateAdmin, async (_req, res) => {
  let client
  try {
    client = await getClient()
    const safeQuery = async (sql, params) => {
      try { return (await client.query(sql, params)).rows }
      catch (err) { console.error('[usage-stats query]', sql.slice(0, 60), err.message); return [] }
    }

    const totalGuias = await safeQuery(`SELECT COUNT(*) AS total FROM guias`)
    const guias30d = await safeQuery(`SELECT COUNT(*) AS total FROM guias WHERE created_at >= now() - INTERVAL '30 days'`)
    const topTenants = await safeQuery(`
      SELECT t.legal_name, t.slug, t.status, COUNT(g.id) AS guias_total,
             COUNT(g.id) FILTER (WHERE g.created_at >= now() - INTERVAL '30 days') AS guias_30d
      FROM tenants t
      LEFT JOIN guias g ON g.tenant_id = t.id
      GROUP BY t.id, t.legal_name, t.slug, t.status
      ORDER BY guias_total DESC LIMIT 10
    `)
    const dbSize = await safeQuery(`SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size`)
    const tarimas = await safeQuery(`SELECT COUNT(*) AS total FROM tarimas`)
    const dispatchFolios = await safeQuery(`SELECT COUNT(*) AS total FROM dispatch_folios`)
    const dispatchFolios30d = await safeQuery(`SELECT COUNT(*) AS total FROM dispatch_folios WHERE created_at >= now() - INTERVAL '30 days'`)
    const usersInternos = await safeQuery(`SELECT COUNT(*) AS total FROM usuarios_internos WHERE activo = true`)
    const totalOBCs = await safeQuery(`SELECT COUNT(*) AS total FROM pick_order_tracking`)
    const obcs30d = await safeQuery(`SELECT COUNT(*) AS total FROM pick_order_tracking WHERE created_at >= now() - INTERVAL '30 days'`)
    const totalScans = await safeQuery(`SELECT COUNT(*) AS total FROM inventory_scans`)
    const scans30d = await safeQuery(`SELECT COUNT(*) AS total FROM inventory_scans WHERE created_at >= now() - INTERVAL '30 days'`)
    const totalDevs = await safeQuery(`SELECT COUNT(*) AS total FROM dev_sesiones WHERE estado = 'confirmado'`)
    const devs30d = await safeQuery(`SELECT COUNT(*) AS total FROM dev_sesiones WHERE estado = 'confirmado' AND confirmado_at >= now() - INTERVAL '30 days'`)
    const totalInboundOrders = await safeQuery(`SELECT COUNT(*) AS total FROM inbound_orders`)
    const inboundOrders30d = await safeQuery(`SELECT COUNT(*) AS total FROM inbound_orders WHERE created_at >= now() - INTERVAL '30 days'`)
    const totalInboundScans = await safeQuery(`SELECT COUNT(*) AS total FROM inbound_scan_events`)
    const inboundScans30d = await safeQuery(`SELECT COUNT(*) AS total FROM inbound_scan_events WHERE created_at >= now() - INTERVAL '30 days'`)
    const totalAnormalidades = await safeQuery(`SELECT COUNT(*) AS total FROM anormalidades`)
    const anormalidades30d = await safeQuery(`SELECT COUNT(*) AS total FROM anormalidades WHERE created_at >= now() - INTERVAL '30 days'`)

    res.json({
      success: true,
      total_guias: Number(totalGuias[0]?.total ?? 0),
      guias_last_30d: Number(guias30d[0]?.total ?? 0),
      total_tarimas: Number(tarimas[0]?.total ?? 0),
      total_folios: Number(dispatchFolios[0]?.total ?? 0),
      folios_last_30d: Number(dispatchFolios30d[0]?.total ?? 0),
      active_scanners: Number(usersInternos[0]?.total ?? 0),
      db_size: dbSize[0]?.db_size ?? 'N/A',
      top_tenants: topTenants,
      total_obcs: Number(totalOBCs[0]?.total ?? 0),
      obcs_last_30d: Number(obcs30d[0]?.total ?? 0),
      total_scans: Number(totalScans[0]?.total ?? 0),
      scans_last_30d: Number(scans30d[0]?.total ?? 0),
      total_devoluciones: Number(totalDevs[0]?.total ?? 0),
      devoluciones_last_30d: Number(devs30d[0]?.total ?? 0),
      total_recepcion_ordenes: Number(totalInboundOrders[0]?.total ?? 0),
      recepcion_ordenes_last_30d: Number(inboundOrders30d[0]?.total ?? 0),
      total_recepcion_scans: Number(totalInboundScans[0]?.total ?? 0),
      recepcion_scans_last_30d: Number(inboundScans30d[0]?.total ?? 0),
      total_anormalidades: Number(totalAnormalidades[0]?.total ?? 0),
      anormalidades_last_30d: Number(anormalidades30d[0]?.total ?? 0),
    })
  } catch (err) {
    console.error('[admin/usage-stats]', err)
    res.status(500).json({ error: 'Error interno' })
  } finally {
    if (client) client.release()
  }
})

// GET /api/admin/analytics/landing — landing page event aggregates
router.get('/analytics/landing', authenticateAdmin, async (_req, res) => {
  let client
  try {
    client = await getClient()
    const safeQuery = async (sql, params) => {
      try { return (await client.query(sql, params)).rows }
      catch { return [] }
    }

    const totals = await safeQuery(`
      SELECT
        COUNT(*) FILTER (WHERE event_type = 'page_visit')  AS total_visits,
        COUNT(*) FILTER (WHERE event_type = 'form_submit') AS total_submissions,
        COUNT(*) FILTER (WHERE event_type = 'cta_click')   AS total_cta_clicks,
        COUNT(*) FILTER (WHERE event_type = 'plan_select') AS total_plan_selects,
        COUNT(*) FILTER (WHERE event_type = 'page_visit'  AND created_at >= now() - INTERVAL '7 days') AS visits_7d,
        COUNT(*) FILTER (WHERE event_type = 'form_submit' AND created_at >= now() - INTERVAL '7 days') AS submissions_7d
      FROM landing_events
    `)
    const planStats = await safeQuery(`
      SELECT payload->>'plan' AS plan, COUNT(*) AS count
      FROM landing_events
      WHERE event_type = 'plan_select' AND payload->>'plan' IS NOT NULL
      GROUP BY payload->>'plan'
      ORDER BY count DESC
    `)
    const recentEvents = await safeQuery(`
      SELECT event_type, payload, created_at
      FROM landing_events
      ORDER BY created_at DESC LIMIT 50
    `)
    const dailyVisits = await safeQuery(`
      SELECT ${dateInTZ('created_at', 'America/Mexico_City')} AS date, COUNT(*) AS visits
      FROM landing_events
      WHERE event_type = 'page_visit' AND created_at >= now() - INTERVAL '14 days'
      GROUP BY ${dateInTZ('created_at', 'America/Mexico_City')}
      ORDER BY date ASC
    `)

    const t = totals[0] || {}
    const visits = Number(t.total_visits ?? 0)
    const submissions = Number(t.total_submissions ?? 0)
    const conversionRate = visits > 0 ? ((submissions / visits) * 100).toFixed(1) : '0'

    res.json({
      success: true,
      data: {
        total_visits: visits,
        total_submissions: submissions,
        total_cta_clicks: Number(t.total_cta_clicks ?? 0),
        total_plan_selects: Number(t.total_plan_selects ?? 0),
        visits_7d: Number(t.visits_7d ?? 0),
        submissions_7d: Number(t.submissions_7d ?? 0),
        conversion_rate: conversionRate,
        plan_stats: planStats,
        recent_events: recentEvents,
        daily_visits: dailyVisits,
      },
    })
  } catch (err) {
    console.error('[admin/analytics/landing]', err)
    res.status(500).json({ error: 'Error interno' })
  } finally {
    if (client) client.release()
  }
})

// GET /api/admin/notifications?status=failed
router.get('/notifications', authenticateAdmin, async (req, res) => {
  try {
    const status = req.query.status
    const base = 'SELECT * FROM notifications_outbox'
    const result = status
      ? await query(`${base} WHERE status = $1 ORDER BY created_at DESC LIMIT 100`, [status])
      : await query(`${base} ORDER BY created_at DESC LIMIT 100`)
    res.json({ success: true, data: result.rows })
  } catch (err) {
    res.status(500).json({ error: 'Error interno' })
  }
})

// POST /api/admin/notifications/:id/retry
router.post('/notifications/:id/retry', authenticateAdmin, async (req, res) => {
  try {
    await query(
      `UPDATE notifications_outbox SET status = 'pending', attempts = 0, last_error = null WHERE id = $1`,
      [req.params.id]
    )
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: 'Error interno' })
  }
})

// PATCH /api/admin/notifications/:id/status
router.patch('/notifications/:id/status', authenticateAdmin, async (req, res) => {
  try {
    const { status } = req.body
    if (!['pending', 'sent', 'failed'].includes(status)) {
      return res.status(400).json({ error: 'Estado inválido' })
    }
    await query(`UPDATE notifications_outbox SET status = $1 WHERE id = $2`, [status, req.params.id])
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: 'Error interno' })
  }
})

// DELETE /api/admin/notifications/:id
router.delete('/notifications/:id', authenticateAdmin, async (req, res) => {
  try {
    await query(`DELETE FROM notifications_outbox WHERE id = $1`, [req.params.id])
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: 'Error interno' })
  }
})

// GET /api/admin/tenants/:id/modules
router.get('/tenants/:id/modules', authenticateAdmin, async (req, res) => {
  try {
    const result = await query(
      `SELECT module_code, enabled, enabled_at, enabled_by, disabled_at, disabled_by, notes, updated_at
       FROM tenant_modules WHERE tenant_id = $1 ORDER BY module_code`,
      [req.params.id]
    )
    res.json({ success: true, data: result.rows })
  } catch (err) {
    console.error('[admin/tenants/:id/modules GET]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// PUT /api/admin/tenants/:id/modules/:code — toggle a single module
router.put('/tenants/:id/modules/:code', authenticateAdmin, async (req, res) => {
  const { enabled, notes } = req.body
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled (boolean) es requerido' })
  }
  try {
    await query(
      `INSERT INTO tenant_modules (tenant_id, module_code, enabled, enabled_at, enabled_by, disabled_at, disabled_by, notes)
       VALUES ($1, $2, $3,
         CASE WHEN $3 THEN now() ELSE NULL END,
         CASE WHEN $3 THEN $4 ELSE NULL END,
         CASE WHEN $3 THEN NULL ELSE now() END,
         CASE WHEN $3 THEN NULL ELSE $4 END,
         $5)
       ON CONFLICT (tenant_id, module_code) DO UPDATE SET
         enabled     = EXCLUDED.enabled,
         enabled_at  = CASE WHEN EXCLUDED.enabled AND NOT tenant_modules.enabled THEN now() ELSE tenant_modules.enabled_at END,
         enabled_by  = CASE WHEN EXCLUDED.enabled AND NOT tenant_modules.enabled THEN $4 ELSE tenant_modules.enabled_by END,
         disabled_at = CASE WHEN NOT EXCLUDED.enabled AND tenant_modules.enabled THEN now() ELSE tenant_modules.disabled_at END,
         disabled_by = CASE WHEN NOT EXCLUDED.enabled AND tenant_modules.enabled THEN $4 ELSE tenant_modules.disabled_by END,
         notes       = COALESCE($5, tenant_modules.notes),
         updated_at  = now()`,
      [req.params.id, req.params.code, enabled, String(req.admin.id), notes || null]
    )
    adminAudit(req.admin.id, enabled ? 'ENABLE_MODULE' : 'DISABLE_MODULE', 'tenant_module',
      req.params.id, { module_code: req.params.code })
    res.json({ success: true })
  } catch (err) {
    console.error('[admin/tenants/:id/modules/:code PUT]', err)
    res.status(500).json({ error: 'Error interno' })
  }
})

// DELETE /api/admin/notifications (bulk delete)
router.delete('/notifications', authenticateAdmin, async (req, res) => {
  try {
    const { ids } = req.body
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids requerido' })
    }
    await query(`DELETE FROM notifications_outbox WHERE id = ANY($1::uuid[])`, [ids])
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: 'Error interno' })
  }
})

// GET /api/admin/error-events — technical errors captured automatically by the app
router.get('/error-events', authenticateAdmin, async (req, res) => {
  let client
  try {
    const {
      tenant_id,
      status,
      severity,
      source,
      date_from,
      date_to,
      q,
      page = 1,
      limit = 50,
    } = req.query
    const rowsLimit = parsePositiveInt(limit, 50, 100)
    const offset = (parsePositiveInt(page, 1, 100000) - 1) * rowsLimit
    const where = []
    const params = []
    const add = (sql, value) => {
      params.push(value)
      where.push(sql.replace('?', `$${params.length}`))
    }

    if (tenant_id) add('e.tenant_id = ?', tenant_id)
    if (status) add('e.status = ?', status)
    if (severity) add('e.severity = ?', severity)
    if (source) add('e.source = ?', source)
    if (date_from) add('e.last_seen_at >= ?', date_from)
    if (date_to) add('e.last_seen_at <= ?', date_to)
    if (q) {
      params.push(`%${String(q).trim()}%`)
      where.push(`(
        e.message ILIKE $${params.length}
        OR e.user_email ILIKE $${params.length}
        OR e.page_url ILIKE $${params.length}
        OR e.api_url ILIKE $${params.length}
        OR e.fingerprint ILIKE $${params.length}
        OR t.legal_name ILIKE $${params.length}
        OR t.slug ILIKE $${params.length}
      )`)
    }

    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const dataParams = [...params, rowsLimit, offset]

    client = await getClient()
    const events = await client.query(
      `SELECT e.*, COALESCE(t.legal_name, e.tenant_slug) AS tenant_name, t.slug AS tenant_slug_current
         FROM system_error_events e
         LEFT JOIN tenants t ON t.id = e.tenant_id
        ${whereClause}
        ORDER BY
          CASE e.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
          e.last_seen_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      dataParams
    )
    const count = await client.query(`SELECT count(*)::int AS total FROM system_error_events e LEFT JOIN tenants t ON t.id = e.tenant_id ${whereClause}`, params)
    const summary = await client.query(
      `SELECT
         COUNT(*) FILTER (WHERE e.status IN ('open','reviewing'))::int AS active,
         COUNT(*) FILTER (WHERE e.status = 'open')::int AS open,
         COUNT(*) FILTER (WHERE e.status = 'reviewing')::int AS reviewing,
         COUNT(*) FILTER (WHERE e.severity = 'critical' AND e.status IN ('open','reviewing'))::int AS critical,
         COUNT(*) FILTER (WHERE e.severity = 'error' AND e.status IN ('open','reviewing'))::int AS errors,
         COALESCE(SUM(e.occurrences) FILTER (WHERE e.last_seen_at >= now() - INTERVAL '24 hours'), 0)::int AS occurrences_24h,
         MAX(e.last_seen_at) AS latest_at
       FROM system_error_events e
       LEFT JOIN tenants t ON t.id = e.tenant_id
       ${whereClause}`,
      params
    )
    const topTenants = await client.query(
      `SELECT COALESCE(t.legal_name, e.tenant_slug, 'Sin tenant') AS tenant_name,
              e.tenant_id,
              COUNT(*)::int AS active_events,
              COALESCE(SUM(e.occurrences), 0)::int AS occurrences
         FROM system_error_events e
         LEFT JOIN tenants t ON t.id = e.tenant_id
        WHERE e.status IN ('open','reviewing')
        GROUP BY e.tenant_id, COALESCE(t.legal_name, e.tenant_slug, 'Sin tenant')
        ORDER BY active_events DESC, occurrences DESC
        LIMIT 8`
    )

    res.json({
      success: true,
      events: events.rows,
      total: count.rows[0]?.total || 0,
      summary: summary.rows[0] || {},
      top_tenants: topTenants.rows,
    })
  } catch (err) {
    console.error('[admin/error-events GET]', err.message)
    res.status(500).json({ error: 'Error interno' })
  } finally {
    if (client) client.release()
  }
})

// PATCH /api/admin/error-events/:id — triage technical error status/notes
router.patch('/error-events/:id', authenticateAdmin, async (req, res) => {
  const { status, admin_notes } = req.body
  const VALID = ['open', 'reviewing', 'resolved', 'ignored']
  if (status && !VALID.includes(status)) return res.status(400).json({ error: 'Estado invalido' })
  try {
    const result = await query(
      `UPDATE system_error_events
          SET status = COALESCE($1, status),
              admin_notes = COALESCE($2, admin_notes),
              resolved_at = CASE WHEN $1 IN ('resolved','ignored') THEN now() ELSE resolved_at END,
              resolved_by = CASE WHEN $1 IN ('resolved','ignored') THEN $3 ELSE resolved_by END,
              updated_at = now()
        WHERE id = $4
        RETURNING *`,
      [status || null, admin_notes !== undefined ? admin_notes : null, req.admin.id, req.params.id]
    )
    if (result.rows.length === 0) return res.status(404).json({ error: 'Evento no encontrado' })
    adminAudit(req.admin.id, 'UPDATE_ERROR_EVENT', 'system_error_event', req.params.id, { status })
    res.json({ success: true, event: result.rows[0] })
  } catch (err) {
    console.error('[admin/error-events PATCH]', err.message)
    res.status(500).json({ error: 'Error interno' })
  }
})

// GET /api/admin/bug-reports — list with pagination and status filter
router.get('/bug-reports', authenticateAdmin, async (req, res) => {
  const { status, page = 1, limit = 50 } = req.query
  const rows_limit = Math.min(100, parseInt(limit))
  const offset = (Math.max(1, parseInt(page)) - 1) * rows_limit
  let client
  try {
    const whereClause = status ? 'WHERE status = $3' : ''
    const dataParams = status ? [rows_limit, offset, status] : [rows_limit, offset]
    const countParams = status ? [status] : []

    client = await getClient()
    const reports = await client.query(
      `SELECT id, tenant_id, tenant_name, user_email, user_name, description, page_url,
              status, admin_notes, created_at, updated_at
         FROM bug_reports ${whereClause}
        ORDER BY created_at DESC
        LIMIT $1 OFFSET $2`,
      dataParams
    )
    const count = await client.query(
      `SELECT count(*)::int AS total FROM bug_reports ${status ? 'WHERE status = $1' : ''}`,
      countParams
    )
    res.json({ reports: reports.rows, total: count.rows[0].total })
  } catch (err) {
    console.error('[admin/bug-reports GET]', err.message)
    res.status(500).json({ error: 'Error interno' })
  } finally {
    if (client) client.release()
  }
})

// PATCH /api/admin/bug-reports/:id — update status and/or admin_notes
router.patch('/bug-reports/:id', authenticateAdmin, async (req, res) => {
  const { status, admin_notes } = req.body
  const VALID = ['pending', 'reviewing', 'resolved']
  if (status && !VALID.includes(status)) {
    return res.status(400).json({ error: 'Estado invalido' })
  }
  try {
    const result = await query(
      `UPDATE bug_reports
          SET status      = COALESCE($1, status),
              admin_notes = COALESCE($2, admin_notes),
              updated_at  = now()
        WHERE id = $3
        RETURNING *`,
      [status || null, admin_notes !== undefined ? admin_notes : null, req.params.id]
    )
    if (result.rows.length === 0) return res.status(404).json({ error: 'Reporte no encontrado' })
    res.json({ report: result.rows[0] })
  } catch (err) {
    console.error('[admin/bug-reports/:id PATCH]', err.message)
    res.status(500).json({ error: 'Error interno' })
  }
})

export default router
