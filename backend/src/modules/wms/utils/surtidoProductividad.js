/**
 * Productividad de Surtido: reglas de puntos (PS), semaforo, ranking y bono, tomadas del archivo
 * "Sistema de productividad y bono de surtido". Funciones puras: no tocan la base ni el reloj.
 */

export const DEFAULT_SETTINGS = Object.freeze({
  peso_obc: 2.25,          // puntos por orden surtida
  peso_caja: 0.12,         // puntos por caja
  desc_error: 5,           // descuento por error confirmado
  meta_obc: 23,            // meta diaria por surtidor: ordenes
  meta_cajas: 400,         // meta diaria por surtidor: cajas
  piso_obc: 18,            // piso diario: ordenes
  piso_cajas: 320,         // piso diario: cajas
  tope_ps: 180,            // tope diario de PS que paga
  pago_ps: 1,              // MXN por PS entre piso y meta
  pago_ps_acel: 3,         // MXN por PS arriba de la meta
  bolsa_cierre: 10,        // MXN por surtidor presente y dia
  candado_semanal: 80,     // promedio semanal minimo de PS para cobrar bono
  tope_semanal: 1500,      // MXN maximo por surtidor y semana
  horas_turno: 8,          // para cajas por hora
  factor_sabado: 0.5,      // el sabado meta, piso y tope valen este factor
  semana_inicio: 6,        // dia en que empieza la semana de bono: 0 domingo ... 6 sabado (sabado a viernes)
  val_meta_cajas: 1000,    // meta diaria de validacion: cajas
  val_meta_obc: 0,         // meta diaria de validacion: ordenes (0 = sin meta)
})

const LIMITS = { min: 0, max: 1_000_000 }

/** Mezcla lo guardado con los valores por defecto, descartando claves y valores no numericos. */
export function normalizeSettings(input) {
  const out = { ...DEFAULT_SETTINGS }
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const raw = input?.[key]
    if (raw === undefined || raw === null || raw === '') continue
    const n = Number(raw)
    if (Number.isFinite(n) && n >= LIMITS.min && n <= LIMITS.max) out[key] = n
  }
  // El dia de inicio de semana es un entero de 0 a 6.
  if (!Number.isInteger(out.semana_inicio) || out.semana_inicio < 0 || out.semana_inicio > 6) out.semana_inicio = DEFAULT_SETTINGS.semana_inicio
  return out
}

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d

// El Excel redondea meta y piso a puntos enteros (23 OBC + 400 cajas = 99.75 -> 100; 18 + 320 = 78.9 -> 79).
export const metaPs = (s) => Math.round(s.meta_obc * s.peso_obc + s.meta_cajas * s.peso_caja)
export const pisoPs = (s) => Math.round(s.piso_obc * s.peso_obc + s.piso_cajas * s.peso_caja)

const DAY_MS = 86400000
const toUtc = (key) => { const [y, m, d] = String(key).split('-').map(Number); return Date.UTC(y, m - 1, d) }
const toKey = (ms) => new Date(ms).toISOString().slice(0, 10)

/** Primer dia de la semana (0 domingo ... 6 sabado) que contiene la fecha. Con 6 la semana va de sabado a viernes. */
export function weekStartOn(dateKey, startDow) {
  const ms = toUtc(dateKey)
  const dow = new Date(ms).getUTCDay()
  return toKey(ms - ((dow - startDow + 7) % 7) * DAY_MS)
}

export const addDays = (dateKey, days) => toKey(toUtc(dateKey) + days * DAY_MS)

/** Sabado (YYYY-MM-DD) cuenta medio dia. */
export function dayFactor(dateKey, s) {
  const [y, m, d] = String(dateKey).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 6 ? s.factor_sabado : 1
}

/**
 * Puntos, cumplimiento, semaforo y pago por productividad de un surtidor en un dia.
 * La meta por surtidor (OBC y cajas maximos que puede surtir en su turno) viene de la configuracion;
 * el sabado vale medio turno. La meta del DIA (total del equipo) se evalua aparte con dayStatus.
 */
export function scorePickerDay(row, s) {
  const factor = dayFactor(row.fecha, s)
  const obc = Number(row.obc) || 0
  const cajas = Number(row.cajas) || 0
  const errores = Number(row.errores) || 0
  const ps = round(obc * s.peso_obc + cajas * s.peso_caja - errores * s.desc_error)
  const meta = metaPs(s) * factor
  const piso = pisoPs(s) * factor
  const tope = s.tope_ps * factor
  const semaforo = ps >= meta ? 'verde' : ps >= piso ? 'amarillo' : 'rojo'
  const pagoBase = Math.min(Math.max(ps - piso, 0), Math.max(meta - piso, 0)) * s.pago_ps
  const pagoAcel = Math.min(Math.max(ps - meta, 0), Math.max(tope - meta, 0)) * s.pago_ps_acel
  return {
    factor, ps, meta_ps: round(meta), piso_ps: round(piso),
    cumplimiento: meta > 0 ? round(ps / meta, 4) : 0,
    semaforo, cumple: ps >= meta,
    cajas_hora: s.horas_turno * factor > 0 ? round(cajas / (s.horas_turno * factor), 3) : 0,
    pago_productividad: round(pagoBase + pagoAcel),
  }
}

/**
 * Estado de un dia contra su meta (total del equipo, definido a mano): se cumple cuando las cajas surtidas
 * (ordenes asignadas ese dia) alcanzan las cajas de la meta. La carga se compara con lo que el equipo presente
 * puede surtir en un turno (presentes x meta por surtidor, en puntos); si la carga la excede, el dia requiere
 * horas extra. Con meta de cajas vacia el dia no tiene meta.
 */
export function dayStatus({ fecha, meta_obc, meta_cajas, nota = null, obc = 0, cajas = 0, presentes = 0 }, s) {
  const mObc = Number(meta_obc) || 0
  const mCajas = Number(meta_cajas) || 0
  const factor = dayFactor(fecha, s)
  const hasGoal = mObc > 0 && mCajas > 0
  const capacidad = presentes * metaPs(s) * factor
  const carga = mObc * s.peso_obc + mCajas * s.peso_caja
  const indice = hasGoal && capacidad > 0 ? round(carga / capacidad, 2) : null
  let tipo = 'sin_meta'
  if (hasGoal) tipo = presentes === 0 ? 'sin_personal' : indice > 1 ? 'requiere_te' : 'normal'
  const completa = hasGoal ? cajas >= mCajas : null
  return {
    fecha, nota, presentes, meta_obc: hasGoal ? mObc : null, meta_cajas: hasGoal ? mCajas : null,
    real_obc: obc, real_cajas: cajas,
    avance_obc: hasGoal ? round(Math.min(obc / mObc, 9.99), 4) : null,
    avance_cajas: hasGoal ? round(Math.min(cajas / mCajas, 9.99), 4) : null,
    completa, tipo, indice_carga: indice, carga_ps: hasGoal ? round(carga, 1) : null,
    bolsa_cierre: completa ? presentes * s.bolsa_cierre : 0,
  }
}

/** Ranking de competencia: empates comparten lugar (igual que COUNTIFS(...>valor)+1 del Excel). */
export function rankBy(items, valueOf) {
  const values = items.map(valueOf)
  return values.map((v) => values.filter((o) => o > v).length + 1)
}

/** Reporte de surtidores: una fila por surtidor y dia, con ranking por dia y totales. */
export function buildPickerReport(rows, s) {
  const scored = rows.map((r) => ({ ...r, ...scorePickerDay(r, s) }))
  const byDay = new Map()
  for (const r of scored) byDay.set(r.fecha, [...(byDay.get(r.fecha) || []), r])
  const ranked = []
  for (const [, dayRows] of [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const ranks = rankBy(dayRows, (r) => r.ps)
    dayRows.forEach((r, i) => ranked.push({ ...r, ranking: ranks[i] }))
  }
  const totals = ranked.reduce((t, r) => ({ obc: t.obc + (Number(r.obc) || 0), cajas: t.cajas + (Number(r.cajas) || 0), errores: t.errores + (Number(r.errores) || 0), ps: round(t.ps + r.ps) }), { obc: 0, cajas: 0, errores: 0, ps: 0 })
  return { rows: ranked, totals }
}

/** Reporte de validadores (datos del sistema): cumplimiento contra la meta diaria de cajas y productividad por hora. */
export function buildValidatorReport(rows, s) {
  const scored = rows.map((r) => {
    const horas = r.horas_activas > 0 ? r.horas_activas : 0
    return {
      ...r,
      cumple: s.val_meta_cajas > 0 ? r.cajas >= s.val_meta_cajas : null,
      cumplimiento: s.val_meta_cajas > 0 ? round(r.cajas / s.val_meta_cajas, 4) : null,
      productividad: horas > 0 ? round(r.cajas / horas, 3) : 0,
    }
  })
  const byDay = new Map()
  for (const r of scored) byDay.set(r.fecha, [...(byDay.get(r.fecha) || []), r])
  const ranked = []
  for (const [, dayRows] of [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const ranks = rankBy(dayRows, (r) => r.productividad)
    dayRows.forEach((r, i) => ranked.push({ ...r, ranking: ranks[i] }))
  }
  const totals = ranked.reduce((t, r) => ({ obc: t.obc + r.obc, cajas: t.cajas + r.cajas, errores: t.errores + r.errores }), { obc: 0, cajas: 0, errores: 0 })
  return { rows: ranked, totals }
}

/**
 * Bono semanal estimado de un surtidor. `days` son sus dias ya puntuados de la semana
 * ({ fecha, ps, factor, piso_ps, pago_productividad, asistencia, dia_completo }). Reglas del Excel: candado por promedio
 * de PS equivalente (el sabado se divide entre su factor), falta injustificada = sin bono, tope semanal.
 * La bolsa de cierre se paga por dia trabajado si el dia se completo (`dia_completo`) y la persona alcanzo el piso.
 */
export function weeklyBono(days, s, { participa = true } = {}) {
  const worked = days.filter((d) => d.asistencia !== 'Falta injustificada' && d.asistencia !== 'Falta justificada' && d.asistencia !== 'Descanso')
  const faltas = days.filter((d) => d.asistencia === 'Falta injustificada').length
  const avg = worked.length > 0 ? worked.reduce((t, d) => t + d.ps / d.factor, 0) / worked.length : 0
  const productividad = round(worked.reduce((t, d) => t + d.pago_productividad, 0))
  // Bolsa de cierre: por cada dia trabajado en que el equipo completo la meta del dia y la persona llego al piso.
  const compromiso = round(worked.reduce((t, d) => t + (d.dia_completo && d.ps >= (d.piso_ps ?? pisoPs(s) * d.factor) ? s.bolsa_cierre : 0), 0))
  let estatus = 'paga'
  if (!participa) estatus = 'no_participa'
  else if (days.length === 0) estatus = 'sin_captura'
  else if (faltas > 0) estatus = 'sin_bono_falta'
  else if (avg < s.candado_semanal) estatus = 'sin_bono_promedio'
  const bono = estatus === 'paga' ? round(Math.min(productividad + compromiso, s.tope_semanal)) : 0
  return {
    estatus, bono, productividad, compromiso, faltas,
    dias_trabajados: worked.length, ps_promedio: round(avg, 3),
  }
}
