import { Router } from 'express'
import { authenticateToken, loadFullUser, auditLog } from '../../../shared/middleware/auth.js'
import { requirePermission, requireAnyPermission, getPermissionLevel, resolvePermission } from '../../../shared/middleware/permissions.js'
import { getToday, safeTz } from '../../../shared/utils/dateUtils.js'
import { UUID_RE } from '../../../config/database.js'
import {
  normalizeOrdersPayload, normalizeReason, normalizeLabelConfig, optionalCount, ANOMALY_REASONS, normalizeMembers, parseOrderList, MAX_ORDERS_PER_REQUEST,
} from '../utils/valorAnadido.js'
import {
  assignOrders, saveLabelConfig, addNote, markAnomaly, resolveAnomaly, unassignOrders, updateOrderMembers, completeOrder, reopenOrder,
} from '../utils/valorAnadidoStore.js'
import {
  productivityByPersonDay, personOrders, buildDayView, buildWeekView, weekStartOf, addDaysToKey, isDateKey,
  completedForSummary, buildSummary,
} from '../utils/valorAnadidoReports.js'
import { toTitleCase } from '../../../shared/utils/nameCase.js'


const router = Router()
const base = [authenticateToken, loadFullUser]
const fail = (res, status, error) => res.status(status).json({ success: false, error })
const tzOf = (req) => safeTz(req.fullUser?.zona_horaria)
const ctxOf = (req) => ({
  tenantId: req.tenantId, userId: req.fullUser?.id ?? null,
  userNombre: req.fullUser?.nombre_completo || req.fullUser?.email || null,
})
const serverError = (res, label, err) => {
  console.error(`valor-anadido ${label} error:`, err.message)
  return fail(res, 500, 'Error en Valor Añadido')
}

/** Resuelve los integrantes en el servidor: ids de operadores activos del tenant (nunca nombres del cliente). */
async function resolveAssignee(req, body) {
  if (body.team_id) {
    if (!UUID_RE.test(String(body.team_id))) return { error: 'team_invalid' }
    const { rows: teams } = await req.tQuery(
      'SELECT id, nombre FROM va_teams WHERE id = $1 AND tenant_id = $2 AND activo = true', [body.team_id, req.tenantId])
    if (teams.length === 0) return { error: 'team_not_found' }
    const { rows } = await req.tQuery(
      `SELECT s.id, s.nombre FROM va_team_members m JOIN va_operadores s ON s.id = m.operador_id
        WHERE m.team_id = $1 AND m.tenant_id = $2 AND s.activo = true ORDER BY s.nombre`, [body.team_id, req.tenantId])
    if (rows.length === 0) return { error: 'team_empty' }
    return { members: rows, kind: 'team', teamId: teams[0].id, teamNombre: teams[0].nombre }
  }
  const ids = Array.isArray(body.operator_ids) ? body.operator_ids : (body.operator_id ? [body.operator_id] : [])
  const parsed = normalizeMembers(ids.map((id) => ({ id })))
  if (parsed.error) return { error: parsed.error }
  const { rows } = await req.tQuery(
    'SELECT id, nombre FROM va_operadores WHERE tenant_id = $1 AND activo = true AND id = ANY($2::int[]) ORDER BY nombre',
    [req.tenantId, parsed.members.map((m) => m.id)])
  if (rows.length !== parsed.members.length) return { error: 'operator_not_found' }
  return { members: rows, kind: rows.length > 1 ? 'team' : 'individual', teamId: null, teamNombre: null }
}

const ordersFrom = (body) => normalizeOrdersPayload(body.orders ?? parseOrderList(body.list).map((obc) => ({ obc })))

// ── Lectura ────────────────────────────────────────────────────────────────

router.get('/overview', ...base, requirePermission('valor_anadido.ordenes', 'ver'), async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 90, 1), 730)
    const va = await req.tQuery(
      `SELECT id, outbound_order_no, requiere_etiquetado, status, assignee_kind, team_id, team_nombre, members, cajas, piezas,
              etiqueta_cajas, cajas_etiquetas, etiqueta_sku, sku_codigo, sku_etiquetas,
              anomalia_motivo, anomalia_nota, anomalia_at, anomalia_por, completado_tipo, cajas_descontadas, sku_descontadas,
              assigned_at, assigned_by_nombre, completed_at, completed_by_nombre, reopen_count, updated_at
         FROM va_orders WHERE tenant_id = $1 AND (updated_at >= now() - make_interval(days => $2) OR status = 'assigned' OR anomalia_at IS NOT NULL)
        ORDER BY updated_at DESC`, [req.tenantId, days])
    const dispatch = await req.tQuery(
      `SELECT fo.outbound_order_no,
              CASE WHEN bool_or(f.estado = 'cerrado' OR fo.estado IN ('cargado', 'entregado')) THEN 'despachada' ELSE 'en_folio' END AS dispatch_estado
         FROM dispatch_folio_orders fo JOIN dispatch_folios f ON f.id = fo.folio_id
        WHERE fo.tenant_id = $1 AND f.estado <> 'cancelado' AND f.deleted_at IS NULL AND fo.estado <> 'devolucion'
          AND fo.created_at >= now() - make_interval(days => $2)
        GROUP BY fo.outbound_order_no`, [req.tenantId, days])
    res.json({ success: true, data: { orders: va.rows, dispatch: dispatch.rows } })
  } catch (err) { serverError(res, 'overview', err) }
})

// Estado de etiquetado de ordenes concretas: Rastreo y Validacion de Despacho lo leen aqui.
router.get('/status', ...base,
  requireAnyPermission([
    { modulePath: 'valor_anadido.ordenes', action: 'ver' },
    { modulePath: 'despacho.validar', action: 'ver' },
    { modulePath: 'despacho.folios', action: 'ver' },
    { modulePath: 'inventario.rastreo', action: 'ver' },
  ]),
  async (req, res) => {
    try {
      const obcs = parseOrderList(req.query.obcs).slice(0, MAX_ORDERS_PER_REQUEST)
      const { rows } = await req.tQuery(
        `SELECT outbound_order_no, requiere_etiquetado, status, team_nombre, members, assigned_at, completed_at,
                assigned_by_nombre, completed_by_nombre, anomalia_motivo, anomalia_at
           FROM va_orders WHERE tenant_id = $1 AND outbound_order_no = ANY($2::text[])`, [req.tenantId, obcs])
      res.json({ success: true, data: rows })
    } catch (err) { serverError(res, 'status', err) }
  })

router.get('/orders/:obc/events', ...base, requirePermission('valor_anadido.ordenes', 'ver'), async (req, res) => {
  try {
    const { rows } = await req.tQuery(
      `SELECT id, action, from_status, to_status, members, team_nombre, operador_nombres, actor_nombre, reason, created_at
         FROM va_order_events WHERE tenant_id = $1 AND outbound_order_no = $2 ORDER BY created_at DESC, id DESC LIMIT 200`,
      [req.tenantId, req.params.obc])
    res.json({ success: true, data: rows })
  } catch (err) { serverError(res, 'events', err) }
})

const validObc = (value) => typeof value === 'string' && value.length > 0 && value.length <= 100

// Configuracion de etiquetado de una orden (cajas exteriores y/o SKU interno).
router.put('/orders/:obc/config', ...base, requirePermission('valor_anadido.asignar', 'actualizar'), async (req, res) => {
  const parsed = normalizeLabelConfig(req.body)
  if (!validObc(req.params.obc) || parsed.error) return fail(res, 400, parsed.error || 'Orden inválida')
  try {
    const result = await req.tTransaction((client) => saveLabelConfig(
      (sql, params) => client.query(sql, params), ctxOf(req), req.params.obc, parsed.config))
    if (result.ok) await auditLog(req, 'VA_LABEL_CONFIG', 'va_order', req.params.obc, parsed.config)
    res.json({ success: true, data: result })
  } catch (err) { serverError(res, 'config', err) }
})

router.post('/orders/:obc/notes', ...base, requirePermission('valor_anadido.completar', 'crear'), async (req, res) => {
  const note = normalizeReason(req.body.nota)
  if (!validObc(req.params.obc) || !note) return fail(res, 400, 'Escribe una nota de hasta 500 caracteres')
  try {
    await addNote(req.tQuery, ctxOf(req), req.params.obc, note)
    res.status(201).json({ success: true })
  } catch (err) { serverError(res, 'note', err) }
})

router.post('/orders/:obc/anomaly', ...base, requirePermission('valor_anadido.completar', 'crear'), async (req, res) => {
  const nota = normalizeReason(req.body.nota)
  const { motivo } = req.body
  if (!validObc(req.params.obc) || !ANOMALY_REASONS.includes(motivo) || !nota) return fail(res, 400, 'Elige el motivo y escribe qué pasó')
  try {
    const order = { obc: req.params.obc, cajas: optionalCount(req.body.cajas) }
    const result = await req.tTransaction((client) => markAnomaly(
      (sql, params) => client.query(sql, params), ctxOf(req), order, { motivo, nota }))
    if (result.ok) await auditLog(req, 'VA_ANOMALY', 'va_order', req.params.obc, { motivo })
    res.json({ success: true, data: result })
  } catch (err) { serverError(res, 'anomaly', err) }
})

router.post('/orders/:obc/anomaly/resolve', ...base, requirePermission('valor_anadido.completar', 'actualizar'), async (req, res) => {
  if (!validObc(req.params.obc)) return fail(res, 400, 'Orden inválida')
  try {
    const result = await req.tTransaction((client) => resolveAnomaly(
      (sql, params) => client.query(sql, params), ctxOf(req), req.params.obc, normalizeReason(req.body.nota)))
    if (result.ok) await auditLog(req, 'VA_ANOMALY_RESOLVED', 'va_order', req.params.obc, null)
    res.json({ success: true, data: result })
  } catch (err) { serverError(res, 'anomaly-resolve', err) }
})

router.get('/export', ...base, requirePermission('valor_anadido.exportar', 'exportar'), async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 90, 1), 730)
    const { rows } = await req.tQuery(
      `SELECT o.outbound_order_no, o.requiere_etiquetado, o.status, o.team_nombre, o.members, o.cajas, o.piezas,
              o.etiqueta_cajas, o.cajas_etiquetas, o.etiqueta_sku, o.sku_codigo, o.sku_etiquetas,
              o.assigned_at, o.assigned_by_nombre, o.completed_at, o.completed_by_nombre, o.reopen_count
         FROM va_orders o WHERE o.tenant_id = $1 AND o.updated_at >= now() - make_interval(days => $2)
        ORDER BY o.updated_at DESC LIMIT 20000`, [req.tenantId, days])
    await auditLog(req, 'VA_EXPORT', 'va_orders', null, { rows: rows.length, days })
    res.json({ success: true, data: rows })
  } catch (err) { serverError(res, 'export', err) }
})

// ── Operadores (personal de etiquetado, distinto de los surtidores) ──────────

router.get('/operators', ...base, requirePermission('valor_anadido.ordenes', 'ver'), async (req, res) => {
  try {
    const { rows } = await req.tQuery(
      'SELECT id, nombre FROM va_operadores WHERE tenant_id = $1 AND activo = true ORDER BY nombre', [req.tenantId])
    res.json({ success: true, data: rows })
  } catch (err) { serverError(res, 'operators', err) }
})

async function saveOperator(req, res, id) {
  const nombre = toTitleCase(String(req.body.nombre ?? ''))
  if (!nombre || nombre.length > 80) return fail(res, 400, 'Nombre de operador requerido')
  try {
    const { rows } = id
      ? await req.tQuery('UPDATE va_operadores SET nombre = $3 WHERE id = $1 AND tenant_id = $2 AND activo = true RETURNING id, nombre', [id, req.tenantId, nombre])
      : await req.tQuery('INSERT INTO va_operadores (tenant_id, nombre) VALUES ($1, $2) RETURNING id, nombre', [req.tenantId, nombre])
    if (rows.length === 0) return fail(res, 404, 'Operador no encontrado')
    await auditLog(req, id ? 'VA_OPERATOR_UPDATE' : 'VA_OPERATOR_CREATE', 'va_operador', String(rows[0].id), { nombre })
    res.status(id ? 200 : 201).json({ success: true, data: rows[0] })
  } catch (err) {
    if (err.code === '23505') return fail(res, 409, 'Ya existe un operador con ese nombre')
    serverError(res, 'operator-save', err)
  }
}

const operatorId = (value) => (/^[1-9]\d{0,8}$/.test(value) ? Number(value) : null)

router.post('/operators', ...base, requirePermission('valor_anadido.equipos', 'crear'), (req, res) => saveOperator(req, res, null))
router.put('/operators/:id', ...base, requirePermission('valor_anadido.equipos', 'actualizar'), (req, res) => {
  const id = operatorId(req.params.id)
  return id ? saveOperator(req, res, id) : fail(res, 400, 'Operador inválido')
})
// Baja logica: el historial conserva el nombre.
router.delete('/operators/:id', ...base, requirePermission('valor_anadido.equipos', 'eliminar'), async (req, res) => {
  const id = operatorId(req.params.id)
  if (!id) return fail(res, 400, 'Operador inválido')
  try {
    const { rowCount } = await req.tQuery('UPDATE va_operadores SET activo = false WHERE id = $1 AND tenant_id = $2', [id, req.tenantId])
    if (rowCount === 0) return fail(res, 404, 'Operador no encontrado')
    await auditLog(req, 'VA_OPERATOR_DEACTIVATE', 'va_operador', String(id), null)
    res.json({ success: true })
  } catch (err) { serverError(res, 'operator-delete', err) }
})

// ── Equipos ────────────────────────────────────────────────────────────────

router.get('/teams', ...base, requirePermission('valor_anadido.ordenes', 'ver'), async (req, res) => {
  try {
    const { rows } = await req.tQuery(
      `SELECT t.id, t.nombre, t.activo,
              COALESCE(json_agg(json_build_object('id', s.id, 'nombre', s.nombre) ORDER BY s.nombre)
                       FILTER (WHERE s.id IS NOT NULL), '[]') AS members
         FROM va_teams t
         LEFT JOIN va_team_members m ON m.team_id = t.id
         LEFT JOIN va_operadores s ON s.id = m.operador_id AND s.activo = true
        WHERE t.tenant_id = $1 AND ($2::boolean OR t.activo = true)
        GROUP BY t.id ORDER BY t.nombre`, [req.tenantId, req.query.all === '1'])
    res.json({ success: true, data: rows })
  } catch (err) { serverError(res, 'teams', err) }
})

async function saveTeam(req, res, teamId) {
  const nombre = toTitleCase(String(req.body.nombre ?? ''))
  if (!nombre || nombre.length > 80) return fail(res, 400, 'Nombre de equipo requerido')
  const parsed = normalizeMembers((req.body.operator_ids ?? []).map((id) => ({ id })))
  if (parsed.error) return fail(res, 400, 'Un equipo necesita al menos un integrante válido')
  try {
    const out = await req.tTransaction(async (client) => {
      const { rows: ops } = await client.query(
        'SELECT id FROM va_operadores WHERE tenant_id = $1 AND activo = true AND id = ANY($2::int[])',
        [req.tenantId, parsed.members.map((m) => m.id)])
      if (ops.length !== parsed.members.length) return { status: 400, error: 'Hay operadores que no existen o están inactivos' }
      let id = teamId
      if (id) {
        const upd = await client.query(
          'UPDATE va_teams SET nombre = $3, updated_at = now() WHERE id = $1 AND tenant_id = $2 AND activo = true RETURNING id',
          [id, req.tenantId, nombre])
        if (upd.rows.length === 0) return { status: 404, error: 'Equipo no encontrado' }
        await client.query('DELETE FROM va_team_members WHERE team_id = $1 AND tenant_id = $2', [id, req.tenantId])
      } else {
        id = (await client.query('INSERT INTO va_teams (tenant_id, nombre, created_by) VALUES ($1, $2, $3) RETURNING id',
          [req.tenantId, nombre, req.fullUser.id])).rows[0].id
      }
      await client.query(
        `INSERT INTO va_team_members (team_id, tenant_id, operador_id) SELECT $1, $2, unnest($3::int[])`,
        [id, req.tenantId, parsed.members.map((m) => m.id)])
      return { id }
    })
    if (out.error) return fail(res, out.status, out.error)
    await auditLog(req, teamId ? 'VA_TEAM_UPDATE' : 'VA_TEAM_CREATE', 'va_team', out.id, { nombre, members: parsed.members.length })
    res.status(teamId ? 200 : 201).json({ success: true, data: { id: out.id } })
  } catch (err) {
    if (err.code === '23505') return fail(res, 409, 'Ya existe un equipo con ese nombre')
    serverError(res, 'team-save', err)
  }
}

router.post('/teams', ...base, requirePermission('valor_anadido.equipos', 'crear'), (req, res) => saveTeam(req, res, null))
router.put('/teams/:id', ...base, requirePermission('valor_anadido.equipos', 'actualizar'), (req, res) => {
  if (!UUID_RE.test(req.params.id)) return fail(res, 400, 'Equipo inválido')
  return saveTeam(req, res, req.params.id)
})
// Un equipo con historial no se borra: solo se desactiva.
router.delete('/teams/:id', ...base, requirePermission('valor_anadido.equipos', 'actualizar'), async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return fail(res, 400, 'Equipo inválido')
  try {
    const { rowCount } = await req.tQuery(
      'UPDATE va_teams SET activo = false, updated_at = now() WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId])
    if (rowCount === 0) return fail(res, 404, 'Equipo no encontrado')
    await auditLog(req, 'VA_TEAM_DEACTIVATE', 'va_team', req.params.id, null)
    res.json({ success: true })
  } catch (err) { serverError(res, 'team-deactivate', err) }
})

// ── Acciones ───────────────────────────────────────────────────────────────

router.post('/assign', ...base, requirePermission('valor_anadido.asignar', 'crear'), async (req, res) => {
  const parsed = ordersFrom(req.body)
  if (parsed.error) return fail(res, 400, parsed.error)
  try {
    const assignee = await resolveAssignee(req, req.body)
    if (assignee.error) return fail(res, 400, assignee.error)
    const results = await req.tTransaction((client) => assignOrders((s, p) => client.query(s, p), { ...ctxOf(req), canReassign: hasAssignPermission(req, 'actualizar') }, { orders: parsed.orders, ...assignee }))
    await auditLog(req, 'VA_ASSIGN', 'va_orders', null, { orders: results.length, ok: results.filter((r) => r.ok).length, team: assignee.teamNombre })
    res.json({ success: true, data: { results } })
  } catch (err) { serverError(res, 'assign', err) }
})

router.post('/unassign', ...base, requirePermission('valor_anadido.asignar', 'actualizar'), async (req, res) => {
  const parsed = ordersFrom(req.body)
  if (parsed.error) return fail(res, 400, parsed.error)
  try {
    const results = await req.tTransaction((client) => unassignOrders((s, p) => client.query(s, p), ctxOf(req), parsed.orders.map((o) => o.obc)))
    await auditLog(req, 'VA_UNASSIGN', 'va_orders', null, { orders: results.length })
    res.json({ success: true, data: { results } })
  } catch (err) { serverError(res, 'unassign', err) }
})

router.post('/members', ...base, requirePermission('valor_anadido.asignar', 'actualizar'), async (req, res) => {
  const obc = String(req.body.obc ?? '').trim()
  const reason = normalizeReason(req.body.reason)
  if (!obc) return fail(res, 400, 'Orden requerida')
  try {
    const assignee = await resolveAssignee(req, { operator_ids: req.body.operator_ids })
    if (assignee.error) return fail(res, 400, assignee.error)
    const result = await req.tTransaction((client) => updateOrderMembers((s, p) => client.query(s, p), ctxOf(req), { obc, members: assignee.members, reason }))
    if (result.ok) await auditLog(req, 'VA_MEMBERS_UPDATE', 'va_orders', obc, { members: assignee.members.length })
    res.json({ success: true, data: { results: [result] } })
  } catch (err) { serverError(res, 'members', err) }
})

// Cada orden va en su propia transaccion: un error en una no detiene las demas.
router.post('/complete', ...base, requirePermission('valor_anadido.completar', 'crear'), async (req, res) => {
  const parsed = ordersFrom(req.body)
  if (parsed.error) return fail(res, 400, parsed.error)
  try {
    let assignWith = null
    if (req.body.assign_with) {
      assignWith = await resolveAssignee(req, req.body.assign_with)
      if (assignWith.error) return fail(res, 400, assignWith.error)
      if (!hasAssignPermission(req)) return fail(res, 403, 'No tienes permisos para asignar')
    }
    const results = []
    for (const order of parsed.orders) {
      try {
        results.push(await req.tTransaction((client) => completeOrder((s, p) => client.query(s, p), ctxOf(req), order, assignWith)))
      } catch (err) {
        console.error('valor-anadido complete order error:', err.message, '| obc:', order.obc)
        results.push({ obc: order.obc, ok: false, code: 'error' })
      }
    }
    await auditLog(req, 'VA_COMPLETE', 'va_orders', null, { orders: results.length, ok: results.filter((r) => r.ok).length })
    res.json({ success: true, data: { results } })
  } catch (err) { serverError(res, 'complete', err) }
})

function hasAssignPermission(req, action = 'crear') {
  const user = req.fullUser
  if (user.es_admin_tenant === true) return true
  return resolvePermission(getPermissionLevel(user.permisos, 'valor_anadido.asignar'), action)
}

router.post('/reopen', ...base, requirePermission('valor_anadido.reabrir', 'actualizar'), async (req, res) => {
  const obc = String(req.body.obc ?? '').trim()
  const reason = normalizeReason(req.body.reason)
  if (!obc) return fail(res, 400, 'Orden requerida')
  if (!reason) return fail(res, 400, 'El motivo es obligatorio')
  try {
    const result = await req.tTransaction((client) => reopenOrder((s, p) => client.query(s, p), ctxOf(req), { obc, reason }))
    if (result.ok) await auditLog(req, 'VA_REOPEN', 'va_orders', obc, { reason })
    res.json({ success: true, data: { results: [result] } })
  } catch (err) { serverError(res, 'reopen', err) }
})

// ── Productividad ──────────────────────────────────────────────────────────

router.get('/productivity', ...base, requirePermission('valor_anadido.productividad', 'ver'), async (req, res) => {
  const tz = tzOf(req)
  const date = req.query.date || getToday(tz)
  if (!isDateKey(date)) return fail(res, 400, 'Fecha inválida')
  const view = req.query.view === 'week' ? 'week' : 'day'
  try {
    const start = view === 'week' ? weekStartOf(date) : date
    const end = addDaysToKey(start, view === 'week' ? 7 : 1)
    const data = await req.tTransaction((client) => productivityByPersonDay((s, p) => client.query(s, p), req.tenantId, tz, start, end))
    const body = view === 'week' ? { view, weekStart: start, ...buildWeekView(data, start) } : { view, date: start, ...buildDayView(data) }
    res.json({ success: true, data: body })
  } catch (err) { serverError(res, 'productivity', err) }
})

const MAX_SUMMARY_DAYS = 93

router.get('/productivity/summary', ...base, requirePermission('valor_anadido.productividad', 'ver'), async (req, res) => {
  const tz = tzOf(req)
  const { from, to } = req.query
  if (!isDateKey(from) || !isDateKey(to) || from > to) return fail(res, 400, 'Rango de fechas inválido')
  if (addDaysToKey(from, MAX_SUMMARY_DAYS) <= to) return fail(res, 400, 'El rango máximo es de tres meses')
  try {
    const rows = await req.tTransaction((client) => completedForSummary(
      (s, p) => client.query(s, p), req.tenantId, tz, from, addDaysToKey(to, 1)))
    res.json({ success: true, data: { from, to, ...buildSummary(rows, from, to) } })
  } catch (err) { serverError(res, 'productivity-summary', err) }
})

router.get('/productivity/person/:id', ...base, requirePermission('valor_anadido.productividad', 'ver'), async (req, res) => {
  const tz = tzOf(req)
  const id = parseInt(req.params.id, 10)
  const from = req.query.from || getToday(tz)
  const to = req.query.to || from
  if (!Number.isInteger(id) || !isDateKey(from) || !isDateKey(to)) return fail(res, 400, 'Parámetros inválidos')
  try {
    const rows = await req.tTransaction((client) => personOrders((s, p) => client.query(s, p), req.tenantId, tz, id, from, addDaysToKey(to, 1)))
    res.json({ success: true, data: rows })
  } catch (err) { serverError(res, 'productivity-person', err) }
})

export default router
