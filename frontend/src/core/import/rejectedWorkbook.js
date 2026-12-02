import * as XLSX from 'xlsx'
import { DATA_SHEET_NAME } from './parseSheet'

const textCell = (value) => ({ t: 's', v: String(value ?? ''), z: '@' })

/**
 * Libro con las filas rechazadas, todo como texto para no alterar codigos.
 * La hoja se llama como la de la plantilla para poder corregirla y volver a subirla.
 *
 * @param {object[]} records al menos uno, todos con las mismas claves
 */
export function buildRejectedWorkbook(records) {
  const headers = Object.keys(records[0])
  const table = [headers, ...records.map((record) => headers.map((header) => record[header]))]
  const cells = table.flatMap((line, r) => line.map(
    (value, c) => [XLSX.utils.encode_cell({ r, c }), textCell(value)],
  ))
  const lastCell = XLSX.utils.encode_cell({ r: table.length - 1, c: headers.length - 1 })
  const sheet = {
    ...Object.fromEntries(cells),
    '!ref': `A1:${lastCell}`,
    '!cols': headers.map((header, index) => ({ wch: index === headers.length - 1 ? 80 : Math.max(header.length + 4, 18) })),
  }
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, DATA_SHEET_NAME)
  return workbook
}
