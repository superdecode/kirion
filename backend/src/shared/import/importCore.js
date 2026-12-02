import { zonedDateTimeToUtc } from '../utils/timezone.js'

/**
 * Nucleo comun del importador de registros externos.
 *
 * Puro y sin reglas de ningun modulo: cada modulo aporta su propio plan.
 */

export const MAX_IMPORT_ROWS = 5000

const LOCAL_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/

/**
 * @param {unknown} value
 * @returns {string}
 */
export function cellText(value) {
  return String(value ?? '').trim()
}

// Textos que hojas de calculo y exportaciones dejan donde no habia codigo.
const PLACEHOLDER_CODES = new Set([
  '#N/A', '#REF!', '#VALUE!', '#DIV/0!', '#NAME?', '#NUM!', '#NULL!',
  'N/A', 'NA', 'NULL', 'NONE', '-', '0',
])

/**
 * Se revisa sobre el valor crudo: la normalizacion convierte `#N/A` en `N/A`.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlaceholderCode(value) {
  return PLACEHOLDER_CODES.has(cellText(value).toUpperCase())
}

// Crear un formateador es caro y cada fila lo necesita: uno por zona.
const wallClockFormatters = new Map()

function wallClockFormatter(tz) {
  if (!wallClockFormatters.has(tz)) {
    wallClockFormatters.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }))
  }
  return wallClockFormatters.get(tz)
}

function wallClockIn(date, tz) {
  const parts = Object.fromEntries(
    wallClockFormatter(tz).formatToParts(date).map((part) => [part.type, part.value])
  )
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

/**
 * @param {Date | string} instant
 * @param {string} tz zona IANA
 * @returns {string} dia local `AAAA-MM-DD`
 */
export function localDay(instant, tz) {
  return wallClockIn(new Date(instant), tz).slice(0, 10)
}

/**
 * Convierte `AAAA-MM-DD HH:MM` de la zona `tz` a un instante.
 * Devuelve null si el formato es otro o la hora local no existe.
 *
 * @param {string} value
 * @param {string} tz zona IANA
 * @returns {Date | null}
 */
export function parseLocalDateTime(value, tz) {
  const text = cellText(value)
  const match = text.match(LOCAL_DATE_TIME_RE)
  if (!match) return null

  const [year, month, day, hour, minute] = match.slice(1).map(Number)
  const date = zonedDateTimeToUtc({ year, month, day, hour, minute }, tz)
  // Ida y vuelta: descarta fechas desbordadas (30 de febrero, hora 24) y saltos de horario.
  return wallClockIn(date, tz) === text ? date : null
}

function headerValue(row, key) {
  return cellText(row[key]).toLowerCase()
}

function groupKey(row, headerKeys) {
  const reference = cellText(row.referencia)
  if (reference) return JSON.stringify(['ref', reference])

  // El dia es el primer bloque del texto local; con fecha invalida sigue siendo determinista.
  const [day] = cellText(row.fecha_hora).split(/\s+/)
  return JSON.stringify(['header', ...headerKeys.map((key) => headerValue(row, key)), day])
}

/**
 * Filas con la misma `referencia` forman un grupo. Sin referencia, las que
 * comparten cabecera y dia local. Conserva el orden de aparicion.
 *
 * @param {object[]} rows
 * @param {string[]} headerKeys
 * @returns {{key: string, reference: string | null, rows: object[]}[]}
 */
export function groupRows(rows, headerKeys) {
  const buckets = new Map()
  for (const row of rows) {
    const key = groupKey(row, headerKeys)
    // El acumulador es local: se llena aqui para no copiar el arreglo por cada fila.
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(row)
  }
  return [...buckets].map(([key, groupedRows]) => ({
    key,
    reference: cellText(groupedRows[0].referencia) || null,
    rows: groupedRows,
  }))
}

/**
 * Errores MIXED_HEADER: filas cuya cabecera difiere de la primera del grupo.
 *
 * @param {object[]} rows filas de un grupo (al menos una)
 * @param {string[]} headerKeys
 * @returns {{row: number, field: string, code: string}[]}
 */
export function mixedHeaderErrors(rows, headerKeys) {
  const [first, ...rest] = rows
  return rest.flatMap((row) => headerKeys
    .filter((key) => headerValue(row, key) !== headerValue(first, key))
    .map((field) => ({ row: row.row, field, code: 'MIXED_HEADER' })))
}

const headerSignature = (row, headerKeys) => JSON.stringify(headerKeys.map((key) => headerValue(row, key)))

/**
 * Una fila sin referencia y sin fecha legible podria pertenecer a cualquier grupo
 * sin referencia con su cabecera, asi que todos deben rechazarse. Cada grupo
 * recibe un BAD_DATE que apunta a la primera de esas filas (uno solo, para que
 * los errores no crezcan en forma cuadratica), salvo el grupo que ya la contiene.
 *
 * @param {{key: string, reference: string | null, rows: object[]}[]} groups
 * @param {string[]} headerKeys
 * @param {string} tz zona IANA
 * @returns {Map<string, {row: number, field: string, code: string}[]>} por clave de grupo
 */
export function undatedSiblingErrors(groups, headerKeys, tz) {
  const unreferenced = groups.filter((group) => !group.reference)
  const firstUndated = new Map()
  for (const row of unreferenced.flatMap((group) => group.rows)) {
    if (parseLocalDateTime(row.fecha_hora, tz)) continue
    const signature = headerSignature(row, headerKeys)
    if (!firstUndated.has(signature)) firstUndated.set(signature, row)
  }
  return new Map(unreferenced.flatMap((group) => {
    const bad = firstUndated.get(headerSignature(group.rows[0], headerKeys))
    if (!bad || group.rows.includes(bad)) return []
    return [[group.key, [{ row: bad.row, field: 'fecha_hora', code: 'BAD_DATE' }]]]
  }))
}

/**
 * @param {{valid: boolean, rowNumbers: number[]}[]} groups
 * @returns {{records: number, rows: number, rejectedRows: number}}
 */
export function summarize(groups) {
  return groups.reduce(
    (total, { valid, rowNumbers }) => (valid
      ? { ...total, records: total.records + 1, rows: total.rows + rowNumbers.length }
      : { ...total, rejectedRows: total.rejectedRows + rowNumbers.length }),
    { records: 0, rows: 0, rejectedRows: 0 }
  )
}
