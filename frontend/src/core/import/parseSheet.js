/**
 * Lectura de archivos .xlsx, .xls y .csv para importar registros.
 * Sin reglas de ningun modulo: cada definicion aporta sus columnas.
 */
import * as XLSX from 'xlsx'
import { MAX_IMPORT_ROWS } from './importFlow'

export const DATA_SHEET_NAME = 'Datos'
export const EXAMPLE_REFERENCE = 'EJEMPLO'
export const ACCEPTED_FILE_TYPES = '.xlsx,.xls,.csv'

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0]
// `<c ... t="d">`: fecha guardada como texto ISO en lugar de numero de serie.
const ISO_DATE_CELL_RE = /<(?:\w+:)?c\s[^>]*\bt=["']d["']/

const DATE_KEY_RE = /^fecha/
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30)
// Seriales entre 1970-01-01 y 2099-12-31; fuera de eso el numero no es una fecha.
const MIN_DATE_SERIAL = 25569
const MAX_DATE_SERIAL = 73051
const DATE_1904_OFFSET = 1462
// Excel conserva 15 digitos: desde 16, el archivo ya perdio los ultimos.
const MAX_EXACT_NUMBER = 1e15
// Formato "000000": los ceros a la izquierda solo existen en el texto mostrado.
const ZERO_PADDED_FORMAT_RE = /^0+$/

// Filas de sobra para el encabezado y vacias: por encima de esto basta con saber que sobran.
const SHEET_ROWS_SLACK = 50

const fileError = (code, cause) => Object.assign(new Error(code), { code, cause })

const startsWith = (bytes, signature) => signature.every((byte, index) => bytes[index] === byte)

function textEncoding(bytes) {
  if (startsWith(bytes, [0xff, 0xfe])) return 'utf-16le'
  if (startsWith(bytes, [0xfe, 0xff])) return 'utf-16be'
  return 'utf-8'
}

// SheetJS 0.18.5 lee como Latin-1 un CSV sin BOM, asi que el texto se decodifica aqui.
function decodeText(bytes) {
  let text
  try {
    text = new TextDecoder(textEncoding(bytes), { fatal: true }).decode(bytes)
  } catch (err) {
    throw fileError('BAD_ENCODING', err)
  }
  // El marcado (HTML o XML disfrazado de .xls) puede traer fechas que SheetJS desplaza.
  if (text.includes('\u0000') || text.trimStart().startsWith('<')) throw fileError('UNREADABLE_FILE')
  return text
}

function parseWorkbook(data, options) {
  try {
    return XLSX.read(data, options)
  } catch (err) {
    throw fileError('UNREADABLE_FILE', err)
  }
}

// SheetJS 0.18.5 desplaza las celdas t="d" segun la zona del navegador y despues
// de leer ya no se distinguen de un numero, por eso se rechaza el archivo.
function hasIsoDateCells(bytes) {
  const zip = XLSX.CFB.read(bytes, { type: 'array' })
  return zip.FullPaths.some((path, index) => (
    /xl\/worksheets\/[^/]+\.xml$/i.test(path)
    && ISO_DATE_CELL_RE.test(new TextDecoder().decode(new Uint8Array(zip.FileIndex[index].content)))
  ))
}

const rowCount = (ref) => {
  const { s, e } = XLSX.utils.decode_range(ref)
  return e.r - s.r + 1
}

// Con sheetRows SheetJS corta en silencio y deja en !fullref el rango real:
// si es mayor, faltan filas y un archivo parcial nunca debe importarse.
function assertNotTruncated({ Sheets }) {
  const truncated = Object.values(Sheets).some((sheet) => (
    sheet['!fullref'] && sheet['!ref'] && rowCount(sheet['!fullref']) > rowCount(sheet['!ref'])
  ))
  if (truncated) throw fileError('TOO_MANY_ROWS')
}

// El CSV no trae !fullref: se lee una fila de mas y, si aparece, el archivo no cabia.
function assertCsvNotTruncated({ Sheets }, sheetRows) {
  const truncated = Object.values(Sheets).some((sheet) => sheet['!ref'] && rowCount(sheet['!ref']) > sheetRows)
  if (truncated) throw fileError('TOO_MANY_ROWS')
}

function readLimited(data, options) {
  const isText = options.type === 'string'
  const workbook = parseWorkbook(data, isText ? { ...options, sheetRows: options.sheetRows + 1 } : options)
  if (isText) assertCsvNotTruncated(workbook, options.sheetRows)
  else assertNotTruncated(workbook)
  return workbook
}

/**
 * @param {ArrayBuffer} buffer contenido del archivo
 * @param {{sheetRows?: number}} [options] tope de filas que lee SheetJS (encabezado incluido)
 * @returns {object} libro de SheetJS
 * @throws {Error & {code: 'UNREADABLE_FILE' | 'BAD_ENCODING' | 'ISO_DATE_CELLS' | 'TOO_MANY_ROWS'}}
 */
export function readWorkbook(buffer, { sheetRows = MAX_IMPORT_ROWS + SHEET_ROWS_SLACK } = {}) {
  const bytes = new Uint8Array(buffer)
  if (bytes.length === 0) throw fileError('UNREADABLE_FILE')
  const isZip = startsWith(bytes, ZIP_SIGNATURE)
  if (!isZip && !startsWith(bytes, OLE_SIGNATURE)) {
    // raw: sin esto SheetJS convierte el texto del CSV en numeros, fechas y formulas.
    return readLimited(decodeText(bytes), { type: 'string', raw: true, sheetRows })
  }
  // cellNF conserva el formato de numero; sheetStubs, las formulas sin valor guardado.
  const workbook = readLimited(bytes, { type: 'array', cellNF: true, sheetStubs: true, sheetRows })
  if (isZip && hasIsoDateCells(bytes)) throw fileError('ISO_DATE_CELLS')
  return workbook
}

// Aritmetica en UTC: la hora escrita en la celda sale igual en cualquier zona.
function serialToText(serial) {
  const minutes = Math.floor(Math.round(serial * 86400) / 60)
  return new Date(EXCEL_EPOCH_MS + minutes * 60000).toISOString().slice(0, 16).replace('T', ' ')
}

const isDateSerial = (value) => value >= MIN_DATE_SERIAL && value < MAX_DATE_SERIAL

/**
 * @param {unknown} value valor crudo de la celda
 * @param {string} key columna; las que empiezan con `fecha` aceptan seriales de Excel
 * @returns {{text: string, error: 'UNSAFE_NUMBER' | null}}
 */
export function cellToText(value, key) {
  if (typeof value === 'number') {
    if (DATE_KEY_RE.test(key)) {
      return { text: isDateSerial(value) ? serialToText(value) : String(value), error: null }
    }
    if (Math.abs(value) >= MAX_EXACT_NUMBER) return { text: '', error: 'UNSAFE_NUMBER' }
  }
  return { text: String(value ?? '').trim(), error: null }
}

const normalizeHeader = (value) => String(value ?? '')
  .normalize('NFD')
  .replace(/[̀-ͯ*]/g, '')
  .trim()
  .toLowerCase()

const normalizeSheetName = (name) => name.replace(/\s/g, '').toLowerCase()

// Con varias hojas y ninguna llamada Datos no se adivina cual trae los registros.
function findDataSheet({ SheetNames, Sheets }) {
  const wanted = normalizeSheetName(DATA_SHEET_NAME)
  const name = SheetNames.find((candidate) => normalizeSheetName(candidate) === wanted)
    ?? (SheetNames.length === 1 ? SheetNames[0] : null)
  return name === null ? null : Sheets[name]
}

// Posiciones absolutas: el rango de la hoja puede no empezar en A1.
function sheetBounds(sheet) {
  if (!sheet['!ref']) return { columnIndexes: [], rowIndexes: [], headerIndex: 0 }
  const { s: start, e: end } = XLSX.utils.decode_range(sheet['!ref'])
  const span = (from, to) => Array.from({ length: Math.max(to - from + 1, 0) }, (_, i) => from + i)
  return {
    columnIndexes: span(start.c, end.c), rowIndexes: span(start.r + 1, end.r), headerIndex: start.r,
  }
}

const cellAt = (sheet, r, c) => sheet[XLSX.utils.encode_cell({ r, c })]

// Un error de Excel, o una formula sin valor guardado, no es una celda vacia.
const isBrokenCell = (cell) => cell.t === 'e' || (cell.t === 'z' && cell.f !== undefined)

// Solo enteros: en un decimal el texto mostrado viene redondeado.
const isZeroPadded = ({ t, v, z, w }) => (
  t === 'n' && Number.isInteger(v) && ZERO_PADDED_FORMAT_RE.test(z ?? '') && Boolean(w)
)

function readCell(cell, key, date1904) {
  if (!cell) return cellToText(null, key)
  if (isBrokenCell(cell)) return { text: '', error: 'CELL_ERROR' }
  if (cell.t === 'z') return cellToText(null, key)
  const isDate = DATE_KEY_RE.test(key)
  const shifted = isDate && date1904 && typeof cell.v === 'number'
  const result = cellToText(shifted ? cell.v + DATE_1904_OFFSET : cell.v, key)
  if (isDate || result.error || !isZeroPadded(cell)) return result
  return { text: cell.w.trim(), error: null }
}

const isImportable = (cells) => (
  cells.some(({ text, error }) => text || error)
  && !cells.some(({ key, text }) => key === 'referencia' && text === EXAMPLE_REFERENCE)
)

// Mismo tope por columna que el servidor; un texto mas largo rechazaria todo el archivo.
const lengthErrors = (cells, rowNumber, limits) => cells
  .filter(({ key, text }) => limits.has(key) && text.length > limits.get(key))
  .map(({ key }) => ({ row: rowNumber, field: key, code: 'TOO_LONG' }))

function toEntry(cells, rowNumber, columns) {
  const limits = new Map(columns.filter((c) => c.maxLength).map((c) => [c.key, c.maxLength]))
  const texts = new Map(cells.map(({ key, text }) => [key, text]))
  return {
    row: {
      row: rowNumber,
      ...Object.fromEntries(columns.map(({ key }) => [key, texts.get(key) ?? ''])),
    },
    errors: cells
      .filter(({ error }) => error)
      .map(({ key, error }) => ({ row: rowNumber, field: key, code: error }))
      .concat(lengthErrors(cells, rowNumber, limits)),
  }
}

function matchColumns(sheet, { columnIndexes, headerIndex }, columns) {
  const headers = columnIndexes.map((index) => ({
    index, name: normalizeHeader(cellAt(sheet, headerIndex, index)?.v),
  }))
  return columns
    .map(({ key }) => ({
      key,
      indexes: headers.filter(({ name }) => name === normalizeHeader(key)).map(({ index }) => index),
    }))
    .filter(({ indexes }) => indexes.length > 0)
}

const structureResult = (errors, missingColumns = []) => ({ rows: [], errors, missingColumns })

/**
 * Una celda con error queda vacia en la fila y se reporta en `errors`: quien use
 * el resultado no debe enviar el archivo mientras haya errores. Los errores de
 * estructura (`MISSING_DATA_SHEET`, `DUPLICATE_COLUMN`) no devuelven filas.
 *
 * @param {object} workbook libro de SheetJS, leido con `readWorkbook`
 * @param {{key: string, required: boolean, maxLength?: number}[]} columns
 * @returns {{rows: object[], errors: {row: number | null, field: string | null,
 *   code: 'UNSAFE_NUMBER' | 'CELL_ERROR' | 'TOO_LONG' | 'DUPLICATE_COLUMN' | 'MISSING_DATA_SHEET'}[],
 *   missingColumns: string[]}}
 */
export function rowsFromWorkbook(workbook, columns) {
  const sheet = findDataSheet(workbook)
  if (!sheet) return structureResult([{ row: null, field: null, code: 'MISSING_DATA_SHEET' }])
  const bounds = sheetBounds(sheet)
  const matches = matchColumns(sheet, bounds, columns)
  const present = new Set(matches.map(({ key }) => key))
  const missingColumns = columns.filter((c) => c.required && !present.has(c.key)).map((c) => c.key)
  const duplicated = matches
    .filter(({ indexes }) => indexes.length > 1)
    .map(({ key }) => ({ row: bounds.headerIndex + 1, field: key, code: 'DUPLICATE_COLUMN' }))
  if (duplicated.length > 0) return structureResult(duplicated, missingColumns)
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904)
  const entries = bounds.rowIndexes.flatMap((rowIndex) => {
    const cells = matches.map(({ key, indexes: [index] }) => (
      { key, ...readCell(cellAt(sheet, rowIndex, index), key, date1904) }
    ))
    return isImportable(cells) ? [toEntry(cells, rowIndex + 1, columns)] : []
  })
  return {
    rows: entries.map((entry) => entry.row),
    errors: entries.flatMap((entry) => entry.errors),
    missingColumns,
  }
}
