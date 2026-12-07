// Ventana de dias para GET /wmshub/order-tracking: pedir solo lo que la pantalla puede mostrar
// en vez de todo el historial (decenas de miles de filas = egress de la base en cada llamada).

export const TRACKING_DAYS_MIN = 30
export const TRACKING_DAYS_MAX = 3650
// Una orden puede asignarse o validarse dias antes o despues de su fecha de entrega.
export const TRACKING_BUFFER_DAYS = 21
// Se redondea hacia arriba en bloques: moverse un dia en un filtro no debe cambiar la consulta ni su cache.
export const TRACKING_DAYS_STEP = 30

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Days back from `now` needed to cover `fromDate` ('YYYY-MM-DD'), plus a safety buffer.
 * Returns undefined for an empty or invalid date, meaning "no window" (full list).
 * @param {string|null|undefined} fromDate
 * @param {Date} [now]
 */
export function trackingDaysFor(fromDate, now = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(fromDate ?? ''))
  if (!match) return undefined
  const from = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const back = Math.ceil((today - from) / DAY_MS)
  const stepped = Math.ceil((back + TRACKING_BUFFER_DAYS) / TRACKING_DAYS_STEP) * TRACKING_DAYS_STEP
  return Math.min(Math.max(stepped, TRACKING_DAYS_MIN), TRACKING_DAYS_MAX)
}
