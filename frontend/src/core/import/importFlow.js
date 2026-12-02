import { classifyOwnership, getCurrentOwner } from '../offline/currentOwner'

/**
 * Logica pura del flujo de importacion. Sin React ni reglas de ningun modulo.
 */

export const MAX_IMPORT_ROWS = 5000
// Vercel rechaza cuerpos de mas de 4.5 MB: se corta antes con margen.
export const MAX_REQUEST_BYTES = 4000000
export const MAX_FILE_BYTES = 10 * 1024 * 1024
// Una celda de Excel admite 32767 caracteres y un grupo puede traer miles de errores.
const MAX_SIBLING_ERRORS = 3

export const GROUP_ERROR_CODES = [
  'REQUIRED', 'BAD_DATE', 'FUTURE_DATE', 'UNKNOWN_OPERATOR', 'BAD_TYPE', 'BAD_STATUS',
  'UNKNOWN_UBICACION', 'DUPLICATE_IN_FILE', 'ALREADY_REGISTERED', 'MIXED_HEADER', 'BAD_CODE',
  'IMPORT_FAILED', 'NOT_PROCESSED', 'GROUP_REJECTED',
]
export const FILE_ERROR_CODES = [
  'UNREADABLE_FILE', 'BAD_ENCODING', 'ISO_DATE_CELLS', 'UNSAFE_NUMBER', 'CELL_ERROR',
  'DUPLICATE_COLUMN', 'MISSING_DATA_SHEET', 'TOO_LONG', 'FILE_TOO_LARGE', 'REQUEST_TOO_LARGE',
]
export const REQUEST_ERROR_CODES = ['NO_ROWS', 'TOO_MANY_ROWS', 'INVALID_ROWS', 'NO_RESPONSE', 'PERMISSION_DENIED']

const KNOWN_CODES = new Set([...GROUP_ERROR_CODES, ...FILE_ERROR_CODES, ...REQUEST_ERROR_CODES])
// El servidor pudo haber guardado algo, o dejo registros sin intentar.
const UNCERTAIN_CODES = new Set(['IMPORT_FAILED', 'NOT_PROCESSED'])
const REQUEST_TIMEOUT_STATUS = 408

export const fill = (text, values) => Object.entries(values).reduce(
  (result, [name, value]) => result.replace(`{${name}}`, () => String(value)), text,
)

/** @param {Record<string, string>} [errorKeys] claves propias del modulo, por codigo */
export function errorText(t, code, errorKeys = {}) {
  if (Object.hasOwn(errorKeys, code)) return t(errorKeys[code])
  return t(`import.error.${KNOWN_CODES.has(code) ? code : 'UNKNOWN'}`)
}

export const canContinue = (summary) => (summary?.records ?? 0) > 0

/** Habilita el envio definitivo. */
export const canCommit = ({ summary, acknowledged, sending, offline, unsynced }) => (
  canContinue(summary) && acknowledged === true && !sending && !offline && !unsynced
)

export const confirmText = (t, summary) => fill(
  t('import.confirm.text'), { records: summary.records, rows: summary.rows },
)

export function rowCountError(rows) {
  if (rows.length === 0) return 'NO_ROWS'
  return rows.length > MAX_IMPORT_ROWS ? 'TOO_MANY_ROWS' : null
}

/** Texto de un error `{row, field, code}`; `withRow` antepone el numero de fila. */
export function describeError(t, { row, field, code }, { withRow = false, errorKeys } = {}) {
  const rowLabel = withRow && row !== null && row !== undefined ? fill(t('import.rowLabel'), { row }) : ''
  const place = [rowLabel, field].filter(Boolean).join(', ')
  const message = errorText(t, code, errorKeys)
  return place ? `${place}: ${message}` : message
}

function siblingReason(t, errors, errorKeys) {
  const shown = errors.slice(0, MAX_SIBLING_ERRORS)
    .map((error) => describeError(t, error, { withRow: true, errorKeys }))
  const hidden = errors.length - shown.length
  const more = hidden > 0 ? [fill(t('import.more'), { count: hidden })] : []
  return `${t('import.reason.groupRejected')}. ${[...shown, ...more].join('; ')}`
}

function errorsByRow(errors) {
  const byRow = new Map()
  // Acumulador local: evita copiar el arreglo por cada error.
  for (const error of errors) {
    if (!byRow.has(error.row)) byRow.set(error.row, [])
    byRow.get(error.row).push(error)
  }
  return byRow
}

// Una fila sin error propio explica por que se rechazo su grupo.
function groupReasons(t, { rowNumbers, errors }, errorKeys) {
  const byRow = errorsByRow(errors)
  // Estas filas no tienen errores propios, asi que el texto es igual para todas.
  const shared = siblingReason(t, errors, errorKeys)
  return rowNumbers.map((rowNumber) => {
    const own = byRow.get(rowNumber)
    const reason = own
      ? own.map((error) => describeError(t, error, { errorKeys })).join('; ')
      : shared
    return [rowNumber, reason]
  })
}

/**
 * La pertenencia al grupo sale de `rowNumbers`: un error puede citar una fila de otro grupo.
 *
 * @param {object[]} rows filas del archivo, sin preparar
 * @param {{valid?: boolean, rowNumbers: number[], errors: object[]}[]} groups
 * @returns {object[]} valores originales de cada fila rechazada mas el motivo
 */
export function rejectedRowsForDownload(rows, groups, t, errorKeys) {
  const reasons = new Map(groups
    .filter((group) => group.valid !== true)
    .flatMap((group) => groupReasons(t, group, errorKeys)))
  const reasonHeader = t('import.download.reason')
  return rows
    .filter(({ row }) => reasons.has(row))
    .map(({ row, ...values }) => ({ ...values, [reasonHeader]: reasons.get(row) }))
}

const STATUS_CODES = { 413: 'REQUEST_TOO_LARGE', 401: 'PERMISSION_DENIED', 403: 'PERMISSION_DENIED' }

export function requestErrorCode(err) {
  if (!err?.response) return 'NO_RESPONSE'
  // El 413 de Vercel no trae JSON: el codigo sale del estado HTTP.
  return err.response.data?.code ?? STATUS_CODES[err.response.status] ?? 'UNKNOWN'
}

export const payloadBytes = (payload) => new TextEncoder().encode(JSON.stringify(payload)).length

export const isPayloadTooLarge = (payload) => payloadBytes(payload) > MAX_REQUEST_BYTES

export async function makeImportPayload(definition, rows, fileName) {
  const extra = await definition.buildExtra?.(rows)
  return { ...extra, rows, file_name: fileName }
}

export const isFileTooLarge = (file) => (file?.size ?? 0) > MAX_FILE_BYTES

// Solo un rechazo 4xx asegura que no se escribio nada.
export function commitNeedsCheck(err) {
  const status = err?.response?.status
  return !(status >= 400 && status < 500 && status !== REQUEST_TIMEOUT_STATUS)
}

export const resultNeedsCheck = (result) => result.rejected.some(
  (group) => group.errors.some(({ code }) => UNCERTAIN_CODES.has(code)),
)

export const resultTotals = ({ created, rejected }) => ({
  records: created.length,
  rows: created.reduce((total, record) => total + record.rows, 0),
  rejectedRows: rejected.reduce((total, group) => total + group.rowNumbers.length, 0),
})

export const isPreviewData = (data) => Array.isArray(data?.groups) && Boolean(data?.summary)

export const isCommitData = (data) => Array.isArray(data?.created) && Array.isArray(data?.rejected)

/**
 * Unsynced captures are invisible to the server, so importing the same boxes
 * first and syncing later would register them twice.
 *
 * Two offline queues exist: the scan queue (`queue`, items tagged by `kind`)
 * and the module queue (`moduleQueue`, items tagged by `type`).
 *
 * @param {{ queue?: { kind?: string }[], moduleQueue?: { type?: string }[] }} queues pending items of this device
 * @param {{ pendingQueueTypes?: string[], pendingQueueKinds?: string[] }} [definition] queue ids owned by the importing module
 * @param {{ tenantId: unknown, userId: unknown } | null} [owner] current user; defaults to the logged-in one
 */
export function hasPendingSync({ queue = [], moduleQueue = [] } = {}, definition = {}, owner = getCurrentOwner(), extraQueue = definition?.getPendingQueue?.() ?? []) {
  const { pendingQueueTypes = [], pendingQueueKinds = [] } = definition ?? {}
  // Items of another user on this device never sync for the current one: they must not block.
  // Unowned legacy items still count; with no known current owner nothing can be told apart.
  const counts = (item) => !owner || classifyOwnership(item, owner) !== 'foreign'
  return extraQueue.some(counts) || moduleQueue.some((item) => pendingQueueTypes.includes(item.type) && counts(item))
    || queue.some((item) => pendingQueueKinds.includes(item.kind) && counts(item))
}

/**
 * Warning shown when a commit may have written something. The screen where the
 * user checks the saved records is named by `definition.recordsScreenKey`.
 */
export const checkBeforeRetryText = (t, definition) => fill(
  t('import.checkBeforeRetry'),
  { screen: t(definition?.recordsScreenKey ?? 'import.screen.registros') },
)

/**
 * Value of a preview column for a group. Plain columns read the first row of the
 * group; a column with `getValue(group, firstRow)` computes its own text.
 */
export function previewCellValue(column, group, firstRow) {
  const value = column.getValue ? column.getValue(group, firstRow) : firstRow?.[column.key]
  return value || '-'
}

/** Extra lines a module wants under the review totals (`definition.reviewNotes`). */
export const reviewNotesFor = (definition, preview, t) => definition.reviewNotes?.(preview, t) ?? []
