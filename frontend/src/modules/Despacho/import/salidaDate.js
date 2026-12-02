import { fmtDate } from '../../../core/utils/dateFormat'

/**
 * fecha_salida viaja como fecha sola (`AAAA-MM-DD`), que es lo que envia la captura.
 * Una fecha de Excel llega leida como `AAAA-MM-DD 00:00`; aqui se le quita la hora para
 * que ninguna zona horaria la mueva de dia. El servidor hace lo mismo al leerla.
 */
const SALIDA_RE = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)$/

function bareDate(text) {
  const match = typeof text === 'string' ? text.trim().match(SALIDA_RE) : null
  if (!match) return text
  const [year, month, day] = match.slice(1, 4).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  const intact = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  return intact ? text.trim().slice(0, 10) : text
}

/** @param {{rows: object[]}} payload cuerpo de la vista previa o la confirmacion */
export function withBareSalida(payload) {
  return { ...payload, rows: payload.rows.map((row) => ('fecha_salida' in row ? { ...row, fecha_salida: bareDate(row.fecha_salida) } : row)) }
}

// Las importaciones guardan el dia de salida a medianoche UTC.
const utcDateFormatter = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric',
})

export function formatFolioSalida(folio) {
  if (!folio?.fecha_salida) return ''
  if (!folio.import_batch_id) return fmtDate(folio.fecha_salida)
  const date = new Date(folio.fecha_salida)
  return Number.isNaN(date.getTime()) ? '' : utcDateFormatter.format(date)
}
