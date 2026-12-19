import { Router } from 'express'
import { authenticateToken, loadFullUser } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import { getToday, safeTz } from '../../../shared/utils/dateUtils.js'
import { isDateKey, addDaysToKey, weekStartOf } from '../utils/valorAnadidoReports.js'
import {
  DEFAULT_SETTINGS, normalizeSettings, scorePickerDay, buildPickerReport, buildValidatorReport, weeklyBono, metaPs, pisoPs,
} from '../utils/surtidoProductividad.js'

const router = Router()
const base = [authenticateToken, loadFullUser]
const view = requirePermission('surtido.productividad', 'ver')
const edit = requirePermission('surtido.productividad', 'actualizar')
const fail = (res, status, error) => res.status(status).json({ success: false, error })
const serverError = (res, label, err) => {
  console.error(`surtido-productividad ${label} error:`, err.message)
  return fail(res, 500, 'Error en Productividad de Surtido')
}
const who = (req) => req.fullUser?.nombre_completo || req.fullUser?.email || null
const MAX_RANGE_DAYS = 92
const ASISTENCIA = ['Asistió', 'Falta injustificada', 'Falta justificada', 'Descanso']

async function loadSettings(req) {
  const { rows } = await req.tQuery('SELECT settings FROM prod_settings WHERE tenant_id = $1', [req.tenantId])
  return normalizeSettings(rows[0]?.settings)
}

function rangeOf(req) {
  const today = getToday(safeTz(req.fullUser?.zona_horaria))
  const to = isDateKey(req.query.to) ? req.query.to : today
  const from = isDateKey(req.query.from) ? req.query.from : addDaysToKey(to, -6)
  if (from > to) return { error: 'Rango de fechas invalido' }
  if (addDaysToKey(from, MAX_RANGE_DAYS) < to) return { error: `El rango maximo es de ${MAX_RANGE_DAYS} dias` }
  return { from, to }
}

// ── Metas y reglas ────────────────────────────────────────────────────────────
router.get('/config', ...base, view, async (req, res) => {
  try {
    const settings = await loadSettings(req)
    res.json({ success: true, data: { settings, defaults: DEFAULT_SETTINGS, meta_ps: metaPs(settings), piso_ps: pisoPs(settings) } })
  } catch (err) { serverError(res, 'config.get', err) }
})

router.put('/config', ...base, edit, async (req, res) => {
  try {
    const current = await loadSettings(req)
    const settings = normalizeSettings({ ...current, ...(req.body?.settings ?? {}) })
    await req.tQuery(
      `INSERT INTO prod_settings (tenant_id, settings, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (tenant_id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [req.tenantId, JSON.stringify(settings), who(req)])
    res.json({ success: true, data: { settings, meta_ps: metaPs(settings), piso_ps: pisoPs(settings) } })
  } catch (err) { serverError(res, 'config.put', err) }
})

// ── Surtidores ────────────────────────────────────────────────────────────────
router.get('/pickers', ...base, view, async (req, res) => {
  try {
    const { rows } = await req.tQuery(
      'SELECT id, nombre, tipo, participa_bono, activo FROM prod_pickers WHERE tenant_id = $1 ORDER BY activo DESC, nombre', [req.tenantId])
    res.json({ success: true, data: rows })
  } catch (err) { serverError(res, 'pickers.get', err) }
})

function pickerBody(body) {
  const nombre = String(body?.nombre ?? '').trim().slice(0, 120)
  if (!nombre) return { error: 'El nombre es obligatorio' }
  const tipo = body?.tipo === 'maquila' ? 'maquila' : 'interno'
  return {
    nombre, tipo,
    participa_bono: tipo === 'maquila' ? false : body?.participa_bono !== false,
    activo: body?.activo !== false,
  }
}

router.post('/pickers', ...base, edit, async (req, res) => {
  const p = pickerBody(req.body)
  if (p.error) return fail(res, 400, p.error)
  try {
    const { rows } = await req.tQuery(
      `INSERT INTO prod_pickers (tenant_id, nombre, tipo, participa_bono, activo) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, nombre) DO NOTHING RETURNING id, nombre, tipo, participa_bono, activo`,
      [req.tenantId, p.nombre, p.tipo, p.participa_bono, p.activo])
    if (rows.length === 0) return fail(res, 409, 'Ya existe un surtidor con ese nombre')
    res.status(201).json({ success: true, data: rows[0] })
  } catch (err) { serverError(res, 'pickers.post', err) }
})

router.put('/pickers/:id', ...base, edit, async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id)) return fail(res, 400, 'Surtidor invalido')
  const p = pickerBody(req.body)
  if (p.error) return fail(res, 400, p.error)
  try {
    const { rows } = await req.tQuery(
      `UPDATE prod_pickers SET nombre = $3, tipo = $4, participa_bono = $5, activo = $6
        WHERE id = $1 AND tenant_id = $2 RETURNING id, nombre, tipo, participa_bono, activo`,
      [id, req.tenantId, p.nombre, p.tipo, p.participa_bono, p.activo])
    if (rows.length === 0) return fail(res, 404, 'Surtidor no encontrado')
    res.json({ success: true, data: rows[0] })
  } catch (err) {
    if (err.code === '23505') return fail(res, 409, 'Ya existe un surtidor con ese nombre')
    serverError(res, 'pickers.put', err)
  }
})

// ── Captura diaria y reporte de surtidores ────────────────────────────────────
async function pickerRows(req, from, to) {
  const { rows } = await req.tQuery(
    `SELECT d.id, d.picker_id, to_char(d.fecha, 'YYYY-MM-DD') AS fecha, p.nombre AS picker, p.tipo, p.participa_bono,
            d.obc, d.cajas, d.errores, d.horas_te::float AS horas_te, d.asistencia, d.observaciones
       FROM prod_picker_daily d JOIN prod_pickers p ON p.id = d.picker_id AND p.tenant_id = d.tenant_id
      WHERE d.tenant_id = $1 AND d.fecha BETWEEN $2 AND $3
      ORDER BY d.fecha, p.nombre`,
    [req.tenantId, from, to])
  return rows
}

router.get('/surtidores', ...base, view, async (req, res) => {
  const range = rangeOf(req)
  if (range.error) return fail(res, 400, range.error)
  try {
    const settings = await loadSettings(req)
    const rows = await pickerRows(req, range.from, range.to)
    res.json({ success: true, data: { ...range, settings, meta_ps: metaPs(settings), piso_ps: pisoPs(settings), ...buildPickerReport(rows, settings) } })
  } catch (err) { serverError(res, 'surtidores', err) }
})

function dailyRow(raw) {
  const picker_id = Number(raw?.picker_id)
  const int = (v, max = 100000) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= max ? n : null }
  const horas = Number(raw?.horas_te ?? 0)
  const asistencia = raw?.asistencia ?? 'Asistió'
  if (!Number.isInteger(picker_id) || !isDateKey(raw?.fecha)) return { error: 'Surtidor o fecha invalidos' }
  const obc = int(raw?.obc ?? 0), cajas = int(raw?.cajas ?? 0), errores = int(raw?.errores ?? 0)
  if (obc === null || cajas === null || errores === null) return { error: 'Ordenes, cajas y errores deben ser enteros mayores o iguales a 0' }
  if (!Number.isFinite(horas) || horas < 0 || horas > 24) return { error: 'Las horas extra deben estar entre 0 y 24' }
  if (!ASISTENCIA.includes(asistencia)) return { error: 'Asistencia invalida' }
  return { picker_id, fecha: raw.fecha, obc, cajas, errores, horas_te: horas, asistencia, observaciones: String(raw?.observaciones ?? '').trim().slice(0, 500) || null }
}

router.put('/surtidores/captura', ...base, edit, async (req, res) => {
  const items = Array.isArray(req.body?.rows) ? req.body.rows : null
  if (!items || items.length === 0 || items.length > 200) return fail(res, 400, 'Envia entre 1 y 200 filas')
  const parsed = items.map(dailyRow)
  const bad = parsed.find((r) => r.error)
  if (bad) return fail(res, 400, bad.error)
  try {
    await req.tTransaction(async (client) => {
      for (const r of parsed) {
        await client.query(
          `INSERT INTO prod_picker_daily (tenant_id, picker_id, fecha, obc, cajas, errores, horas_te, asistencia, observaciones, updated_by)
           SELECT $1, p.id, $3, $4, $5, $6, $7, $8, $9, $10 FROM prod_pickers p WHERE p.id = $2 AND p.tenant_id = $1
           ON CONFLICT (tenant_id, picker_id, fecha) DO UPDATE
             SET obc = EXCLUDED.obc, cajas = EXCLUDED.cajas, errores = EXCLUDED.errores, horas_te = EXCLUDED.horas_te,
                 asistencia = EXCLUDED.asistencia, observaciones = EXCLUDED.observaciones, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [req.tenantId, r.picker_id, r.fecha, r.obc, r.cajas, r.errores, r.horas_te, r.asistencia, r.observaciones, who(req)])
      }
    })
    res.json({ success: true, data: { saved: parsed.length } })
  } catch (err) { serverError(res, 'captura', err) }
})

router.delete('/surtidores/captura/:id', ...base, edit, async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id)) return fail(res, 400, 'Registro invalido')
  try {
    const { rowCount } = await req.tQuery('DELETE FROM prod_picker_daily WHERE id = $1 AND tenant_id = $2', [id, req.tenantId])
    if (rowCount === 0) return fail(res, 404, 'Registro no encontrado')
    res.json({ success: true })
  } catch (err) { serverError(res, 'captura.delete', err) }
})

// ── Bono semanal (lunes a sabado) ─────────────────────────────────────────────
router.get('/bono', ...base, view, async (req, res) => {
  const date = isDateKey(req.query.date) ? req.query.date : getToday(safeTz(req.fullUser?.zona_horaria))
  const from = weekStartOf(date)
  const to = addDaysToKey(from, 5)
  try {
    const settings = await loadSettings(req)
    const rows = await pickerRows(req, from, to)
    const byPicker = new Map()
    for (const r of rows) {
      const scored = { ...r, ...scorePickerDay(r, settings) }
      const entry = byPicker.get(r.picker_id) ?? { picker_id: r.picker_id, picker: r.picker, participa_bono: r.participa_bono, days: [] }
      entry.days.push(scored)
      byPicker.set(r.picker_id, entry)
    }
    const people = [...byPicker.values()]
      .map((e) => ({ picker_id: e.picker_id, picker: e.picker, ...weeklyBono(e.days, settings, { participa: e.participa_bono }) }))
      .sort((a, b) => b.bono - a.bono || a.picker.localeCompare(b.picker))
    res.json({ success: true, data: { from, to, people, total: Math.round(people.reduce((t, p) => t + p.bono, 0) * 100) / 100, paying: people.filter((p) => p.estatus === 'paga').length } })
  } catch (err) { serverError(res, 'bono', err) }
})

// ── Validadores (datos del sistema) ───────────────────────────────────────────
router.get('/validadores', ...base, view, async (req, res) => {
  const range = rangeOf(req)
  if (range.error) return fail(res, 400, range.error)
  const tz = safeTz(req.fullUser?.zona_horaria)
  try {
    const settings = await loadSettings(req)
    const { rows } = await req.tQuery(
      `WITH ev AS (
         SELECT COALESCE(e.operator_id, s.operator_id) AS operator_id,
                (e.scanned_at AT TIME ZONE $4)::date AS dia, e.scanned_at,
                COALESCE(e.quantity, 1) AS qty, s.outbound_order_no AS obc, e.scan_result
           FROM pick_events e JOIN pick_sessions s ON s.id = e.session_id AND s.tenant_id = e.tenant_id
          WHERE e.tenant_id = $1
            AND e.scanned_at >= ($2::date)::timestamp AT TIME ZONE $4
            AND e.scanned_at < (($3::date) + 1)::timestamp AT TIME ZONE $4)
       SELECT to_char(ev.dia, 'YYYY-MM-DD') AS fecha, ev.operator_id, COALESCE(u.nombre_completo, 'Sin operador') AS nombre,
              COUNT(DISTINCT ev.obc) FILTER (WHERE ev.scan_result = 'ok')::int AS obc,
              COALESCE(SUM(ev.qty) FILTER (WHERE ev.scan_result = 'ok'), 0)::int AS cajas,
              COUNT(*) FILTER (WHERE ev.scan_result <> 'ok')::int AS errores,
              EXTRACT(EPOCH FROM (MAX(ev.scanned_at) - MIN(ev.scanned_at))) / 3600.0 AS horas_activas
         FROM ev LEFT JOIN usuarios u ON u.id = ev.operator_id
        GROUP BY ev.dia, ev.operator_id, u.nombre_completo
        ORDER BY ev.dia, nombre`,
      [req.tenantId, range.from, range.to, tz])
    const data = rows.map((r) => ({ ...r, horas_activas: Math.round(Number(r.horas_activas) * 100) / 100 }))
    res.json({ success: true, data: { ...range, settings, ...buildValidatorReport(data, settings) } })
  } catch (err) { serverError(res, 'validadores', err) }
})

export default router
