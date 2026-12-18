// Ayudas del reporte de productividad. Los numeros llegan con precision completa del servidor
// y solo se redondean aqui, al mostrarlos.

export const METRICS = ['ordenes', 'cajas', 'piezas']

export function formatCredit(value, decimals = 2) {
  if (value === null || value === undefined) return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  const factor = 10 ** decimals
  return String(Math.round((n + Number.EPSILON) * factor) / factor)
}

const dayKey = (d) => d.toISOString().slice(0, 10)
export function addDaysKey(key, days) {
  const d = new Date(`${key}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return dayKey(d)
}
/** Lunes de la semana (lunes a domingo) de una fecha. */
export function weekStart(key) {
  const dow = new Date(`${key}T00:00:00Z`).getUTCDay()
  return addDaysKey(key, -((dow + 6) % 7))
}
export const weekEnd = (key) => addDaysKey(weekStart(key), 6)

/** Personas que coinciden con la busqueda, de mayor a menor segun la medida. */
export function sortPeople(people, { search = '', metric = 'ordenes', valueOf }) {
  const q = search.trim().toLowerCase()
  return people
    .filter((p) => !q || p.nombre.toLowerCase().includes(q))
    .sort((a, b) => (valueOf(b, metric) ?? -1) - (valueOf(a, metric) ?? -1) || a.nombre.localeCompare(b.nombre, 'es'))
}
export const dayValue = (person, metric) => person[metric]
export const weekValue = (person, metric) => person.total[metric]

/** Filas para exportar a Excel. `t` traduce las etiquetas. */
export function dayExportRows(view, t) {
  const head = [t('va.prod.person'), t('va.prod.metric.ordenes'), t('va.prod.metric.cajas'), t('va.prod.metric.piezas'), t('va.prod.individual'), t('va.prod.team'), t('va.prod.pending')]
  const body = view.people.map((p) => [p.nombre, formatCredit(p.ordenes), formatCredit(p.cajas) ?? '', formatCredit(p.piezas) ?? '', p.individuales, p.equipo, p.asignadas])
  const total = [t('va.prod.total'), formatCredit(view.total.ordenes), formatCredit(view.total.cajas) ?? '', formatCredit(view.total.piezas) ?? '', '', '', '']
  return [head, ...body, total]
}
export function weekExportRows(view, metric, t) {
  const head = [t('va.prod.person'), ...view.days, t('va.prod.total')]
  const cell = (c) => (c ? formatCredit(c[metric]) ?? '' : '')
  const body = view.people.map((p) => [p.nombre, ...view.days.map((d) => cell(p.days[d])), formatCredit(p.total[metric]) ?? ''])
  const total = [t('va.prod.total'), ...view.days.map((d) => formatCredit(view.dayTotals[d][metric]) ?? ''), formatCredit(view.total[metric]) ?? '']
  return [head, ...body, total]
}

export const TREND_METRICS = ['ordenes', 'etiquetasCaja', 'etiquetas', 'productividad']
export const SUMMARY_COLUMNS = ['ordenes', 'etiquetasCaja', 'skus', 'etiquetasSku', 'etiquetas', 'personas', 'productividad']

export const shortDay = (key) => `${key.slice(8)}/${key.slice(5, 7)}`

export function summaryExportRows(summary, t) {
  const head = [t('va.prod.date'), ...SUMMARY_COLUMNS.map((c) => t(`va.summary.${c}`))]
  const line = (label, d) => [label, ...SUMMARY_COLUMNS.map((c) => (d[c] === null ? '' : Number(formatCredit(d[c]))))]
  return [head, ...summary.days.map((d) => line(d.date, d)), line(t('va.prod.total'), summary.total)]
}

export function peopleExportRows(people, t) {
  const head = [t('va.prod.person'), t('va.summary.ordenes'), t('va.summary.etiquetas')]
  return [head, ...people.map((p) => [p.nombre, Number(formatCredit(p.ordenes)), Number(formatCredit(p.etiquetas))])]
}
