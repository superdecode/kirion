import { Router } from 'express'
import { authenticateToken, loadFullUser } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import { getToday, safeTz } from '../../../shared/utils/dateUtils.js'
import { isDateKey, addDaysToKey } from '../utils/valorAnadidoReports.js'
import {
  DEFAULT_SETTINGS, normalizeSettings, weekStartOn, addDays, scorePickerDay, dayStatus, buildPickerReport, buildValidatorReport, weeklyBono, metaPs, pisoPs,
} from '../utils/surtidoProductividad.js'
import { toTitleCase } from '../../../shared/utils/nameCase.js'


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

// ── Surtidores: OBC y cajas salen de la asignacion de surtidores a las ordenes ─────────
const keyOf = (name) => String(name ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const displayName = (name) => toTitleCase(name)

/**
 * Ordenes asignadas por surtidor y dia (fecha de asignacion, sin canceladas) con sus cajas. No depende de la validacion:
 * - con validacion que no llego completa, cuentan las cajas validadas (lo que cruza contra el escaneo);
 * - sin escaneos (traspaleo, o aun sin validar) cuentan las cajas de la orden;
 * - si la orden se cerro con "forzar validacion" no hay forma de cruzar, cuentan las cajas completas de la orden.
 */
async function systemRows(req, from, to, tz) {
  const { rows } = await req.tQuery(
    `WITH ot AS (
       SELECT outbound_order_no, surtidor_nombre, outbound_box_count,
              (COALESCE(notes, '') LIKE '%[Forzado por%') AS forzada,
              (assigned_at AT TIME ZONE $4)::date AS dia
         FROM pick_order_tracking
        WHERE tenant_id = $1 AND surtidor_nombre IS NOT NULL AND status <> 'cancelled'
          AND assigned_at >= ($2::date)::timestamp AT TIME ZONE $4
          AND assigned_at < (($3::date) + 1)::timestamp AT TIME ZONE $4),
     ses AS (
       SELECT outbound_order_no, SUM(total_expected) AS esperadas, SUM(total_scanned) AS validadas
         FROM pick_sessions
        WHERE tenant_id = $1 AND outbound_order_no IN (SELECT outbound_order_no FROM ot)
        GROUP BY outbound_order_no)
     SELECT to_char(ot.dia, 'YYYY-MM-DD') AS fecha, MIN(ot.surtidor_nombre) AS picker,
            COUNT(DISTINCT ot.outbound_order_no)::int AS obc,
            COALESCE(SUM(CASE WHEN NOT ot.forzada AND COALESCE(ses.validadas, 0) > 0 THEN ses.validadas
                              ELSE COALESCE(ot.outbound_box_count, ses.esperadas, 0) END), 0)::int AS cajas
       FROM ot LEFT JOIN ses ON ses.outbound_order_no = ot.outbound_order_no
      GROUP BY ot.dia, UPPER(TRIM(ot.surtidor_nombre))`,
    [req.tenantId, from, to, tz])
  return rows
}

async function manualRows(req, from, to) {
  const { rows } = await req.tQuery(
    `SELECT surtidor_key, surtidor_nombre, to_char(fecha, 'YYYY-MM-DD') AS fecha, errores, asistencia, observaciones,
            updated_by, updated_at
       FROM prod_picker_daily WHERE tenant_id = $1 AND fecha BETWEEN $2 AND $3`, [req.tenantId, from, to])
  return rows
}

// La columna nota llega con la migracion 135; mientras no exista, se trabaja sin ella en vez de fallar.
const MISSING_COLUMN = '42703'

async function goalRows(req, from, to) {
  const params = [req.tenantId, from, to]
  const sql = (nota) => `SELECT to_char(fecha, 'YYYY-MM-DD') AS fecha, meta_obc, meta_cajas, ${nota} AS nota, updated_by, updated_at FROM prod_day_goals
      WHERE tenant_id = $1 AND fecha BETWEEN $2 AND $3`
  let rows
  try {
    ({ rows } = await req.tQuery(sql('nota'), params))
  } catch (err) {
    if (err.code !== MISSING_COLUMN) throw err
    ;({ rows } = await req.tQuery(sql('NULL::text'), params))
  }
  return new Map(rows.map((r) => [r.fecha, r]))
}

/** Une asignacion (sistema), captura (asistencia y errores) y meta del dia en una fila por surtidor y dia. */
async function pickerRows(req, from, to) {
  const tz = safeTz(req.fullUser?.zona_horaria)
  const [sys, manual, goals] = await Promise.all([systemRows(req, from, to, tz), manualRows(req, from, to), goalRows(req, from, to)])
  const merged = new Map()
  for (const r of sys) merged.set(`${r.fecha}|${keyOf(r.picker)}`, { fecha: r.fecha, picker: displayName(r.picker), obc: r.obc, cajas: r.cajas, errores: 0, asistencia: 'Asistió', observaciones: null })
  for (const m of manual) {
    const k = `${m.fecha}|${m.surtidor_key}`
    const base = merged.get(k) ?? { fecha: m.fecha, picker: displayName(m.surtidor_nombre), obc: 0, cajas: 0 }
    merged.set(k, { ...base, errores: m.errores, asistencia: m.asistencia, observaciones: m.observaciones, editado_por: m.updated_by, editado_en: m.updated_at })
  }
  const rows = [...merged.values()]
    .map((r) => ({ ...r, id: `${r.fecha}|${keyOf(r.picker)}`, picker_key: keyOf(r.picker) }))
    .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.picker.localeCompare(b.picker)))
  return { rows, goals }
}

/** Una fila por dia con la meta del equipo, lo surtido (ordenes asignadas), presentes y si se completo. */
function dayList(rows, goals, settings) {
  const byDay = new Map()
  for (const r of rows) {
    const d = byDay.get(r.fecha) ?? { obc: 0, cajas: 0, presentes: 0 }
    d.obc += r.obc; d.cajas += r.cajas
    if (r.asistencia === 'Asistió') d.presentes += 1
    byDay.set(r.fecha, d)
  }
  const dates = new Set([...byDay.keys(), ...goals.keys()])
  return [...dates].sort().map((fecha) => {
    const g = goals.get(fecha)
    const d = byDay.get(fecha) ?? { obc: 0, cajas: 0, presentes: 0 }
    return { ...dayStatus({ fecha, meta_obc: g?.meta_obc, meta_cajas: g?.meta_cajas, nota: g?.nota ?? null, ...d }, settings), editado_por: g?.updated_by ?? null, editado_en: g?.updated_at ?? null }
  })
}

router.get('/surtidores', ...base, view, async (req, res) => {
  const range = rangeOf(req)
  if (range.error) return fail(res, 400, range.error)
  try {
    const settings = await loadSettings(req)
    const { rows, goals } = await pickerRows(req, range.from, range.to)
    res.json({ success: true, data: { ...range, settings, meta_ps: metaPs(settings), piso_ps: pisoPs(settings), dias: dayList(rows, goals, settings), ...buildPickerReport(rows, settings) } })
  } catch (err) { serverError(res, 'surtidores', err) }
})

// Captura de un dia: meta del dia, y asistencia y errores por surtidor (OBC y cajas son solo lectura).
router.get('/dia', ...base, view, async (req, res) => {
  if (!isDateKey(req.query.fecha)) return fail(res, 400, 'Fecha invalida')
  const fecha = req.query.fecha
  try {
    const { rows } = await pickerRows(req, fecha, fecha)
    const { rows: roster } = await req.tQuery('SELECT nombre FROM pick_surtidores WHERE tenant_id = $1 AND activo = true ORDER BY nombre', [req.tenantId])
    const known = new Set(rows.map((r) => r.picker_key))
    const extra = roster.filter((p) => !known.has(keyOf(p.nombre)) && !known.add(keyOf(p.nombre)))
      .map((p) => ({ picker: displayName(p.nombre), picker_key: keyOf(p.nombre), obc: 0, cajas: 0, errores: 0, asistencia: 'Asistió', observaciones: null }))
    const goal = (await goalRows(req, fecha, fecha)).get(fecha) ?? null
    const { rows: last } = await req.tQuery(
      `SELECT meta_obc, meta_cajas FROM prod_day_goals WHERE tenant_id = $1 AND fecha < $2 ORDER BY fecha DESC LIMIT 1`, [req.tenantId, fecha])
    res.json({ success: true, data: {
      fecha, ultima_meta: last[0] ?? null,
      meta_obc: goal?.meta_obc ?? null, meta_cajas: goal?.meta_cajas ?? null, nota: goal?.nota ?? '',
      meta_editado_por: goal?.updated_by ?? null, meta_editado_en: goal?.updated_at ?? null,
      rows: [...rows, ...extra].sort((a, b) => a.picker.localeCompare(b.picker)).map((r) => ({
        nombre: r.picker, obc: r.obc, cajas: r.cajas, errores: r.errores, asistencia: r.asistencia, observaciones: r.observaciones ?? '',
        editado_por: r.editado_por ?? null, editado_en: r.editado_en ?? null,
      })),
    } })
  } catch (err) { serverError(res, 'dia.get', err) }
})

const goalValue = (v) => {
  if (v === null || v === undefined || v === '') return { value: null }
  const n = Number(v)
  return Number.isInteger(n) && n > 0 && n <= 100000 ? { value: n } : { error: true }
}

router.put('/dia', ...base, edit, async (req, res) => {
  const { fecha, rows } = req.body ?? {}
  if (!isDateKey(fecha)) return fail(res, 400, 'Fecha invalida')
  if (!Array.isArray(rows) || rows.length > 300) return fail(res, 400, 'Filas invalidas')
  const obc = goalValue(req.body.meta_obc), cajas = goalValue(req.body.meta_cajas)
  const nota = String(req.body.nota ?? '').trim().slice(0, 500) || null
  if (obc.error || cajas.error) return fail(res, 400, 'La meta debe ser un entero mayor a 0')
  if ((obc.value === null) !== (cajas.value === null)) return fail(res, 400, 'Captura la meta de OBC y la de cajas, o deja ambas vacias')
  const parsed = []
  for (const r of rows) {
    const nombre = toTitleCase(String(r?.nombre ?? '').slice(0, 120))
    const errores = Number(r?.errores ?? 0)
    const asistencia = r?.asistencia ?? 'Asistió'
    if (!nombre) return fail(res, 400, 'Surtidor invalido')
    if (!Number.isInteger(errores) || errores < 0 || errores > 10000) return fail(res, 400, 'Los errores deben ser un entero mayor o igual a 0')
    if (!ASISTENCIA.includes(asistencia)) return fail(res, 400, 'Asistencia invalida')
    parsed.push({ nombre, key: keyOf(nombre), errores, asistencia, observaciones: String(r?.observaciones ?? '').trim().slice(0, 500) || null })
  }
  try {
    await req.tTransaction(async (client) => {
      if (obc.value === null) await client.query('DELETE FROM prod_day_goals WHERE tenant_id = $1 AND fecha = $2', [req.tenantId, fecha])
      else await client.query(
        `INSERT INTO prod_day_goals (tenant_id, fecha, meta_obc, meta_cajas, nota, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tenant_id, fecha) DO UPDATE SET meta_obc = EXCLUDED.meta_obc, meta_cajas = EXCLUDED.meta_cajas, nota = EXCLUDED.nota, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [req.tenantId, fecha, obc.value, cajas.value, nota, who(req)])
      for (const r of parsed) {
        if (r.errores === 0 && r.asistencia === 'Asistió' && !r.observaciones) {
          await client.query('DELETE FROM prod_picker_daily WHERE tenant_id = $1 AND fecha = $2 AND surtidor_key = $3', [req.tenantId, fecha, r.key])
          continue
        }
        await client.query(
          `INSERT INTO prod_picker_daily (tenant_id, surtidor_key, surtidor_nombre, fecha, errores, asistencia, observaciones, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (tenant_id, fecha, surtidor_key) DO UPDATE
             SET surtidor_nombre = EXCLUDED.surtidor_nombre, errores = EXCLUDED.errores, asistencia = EXCLUDED.asistencia,
                 observaciones = EXCLUDED.observaciones, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [req.tenantId, r.key, r.nombre, fecha, r.errores, r.asistencia, r.observaciones, who(req)])
      }
    })
    res.json({ success: true, data: { saved: parsed.length } })
  } catch (err) {
    if (err.code === MISSING_COLUMN) return fail(res, 503, 'Falta aplicar la migracion 135 para guardar la nota de la meta')
    serverError(res, 'dia.put', err)
  }
})

// ── Bono (por defecto la semana de bono, sabado a viernes; se puede elegir fecha inicial y final) ────────
/** Suma los bonos semanales de cada surtidor: el candado y el tope aplican por semana, no por el rango completo. */
function bonoForPerson(days, settings) {
  const weeks = new Map()
  for (const d of days) {
    const start = weekStartOn(d.fecha, settings.semana_inicio)
    weeks.set(start, [...(weeks.get(start) ?? []), d])
  }
  const parts = [...weeks.values()].map((w) => weeklyBono(w, settings))
  const sum = (k) => Math.round(parts.reduce((t, p) => t + p[k], 0) * 100) / 100
  const all = days.filter((d) => !['Falta injustificada', 'Falta justificada', 'Descanso'].includes(d.asistencia))
  const estatus = parts.find((p) => p.estatus === 'paga')?.estatus ?? parts[0]?.estatus ?? 'sin_captura'
  return {
    estatus, bono: sum('bono'), productividad: sum('productividad'), compromiso: sum('compromiso'), faltas: sum('faltas'),
    dias_trabajados: sum('dias_trabajados'), semanas: parts.length,
    ps_promedio: all.length > 0 ? Math.round((all.reduce((t, d) => t + d.ps / d.factor, 0) / all.length) * 1000) / 1000 : 0,
  }
}

router.get('/bono', ...base, view, async (req, res) => {
  const today = getToday(safeTz(req.fullUser?.zona_horaria))
  const anchor = isDateKey(req.query.date) ? req.query.date : today
  const hasRange = isDateKey(req.query.from) && isDateKey(req.query.to)
  try {
    const settings = await loadSettings(req)
    // Sin rango: la semana de bono completa (por defecto sabado a viernes) que contiene la fecha.
    const from = hasRange ? req.query.from : weekStartOn(anchor, settings.semana_inicio)
    const to = hasRange ? req.query.to : addDays(from, 6)
    if (from > to) return fail(res, 400, 'Rango de fechas invalido')
    if (addDaysToKey(from, MAX_RANGE_DAYS) < to) return fail(res, 400, `El rango maximo es de ${MAX_RANGE_DAYS} dias`)
    const { rows, goals } = await pickerRows(req, from, to)
    const done = new Map(dayList(rows, goals, settings).map((d) => [d.fecha, d.completa === true]))
    const byPicker = new Map()
    for (const r of rows) {
      const scored = { ...r, ...scorePickerDay(r, settings), dia_completo: done.get(r.fecha) ?? false }
      const entry = byPicker.get(r.picker_key) ?? { picker: r.picker, days: [] }
      entry.days.push(scored)
      byPicker.set(r.picker_key, entry)
    }
    const people = [...byPicker.entries()]
      .map(([key, e]) => ({ picker_key: key, picker: e.picker, ...bonoForPerson(e.days, settings) }))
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
