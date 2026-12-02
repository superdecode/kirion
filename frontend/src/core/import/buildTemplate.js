/**
 * Plantilla de Excel para importar registros. Sin reglas de ningun modulo.
 */
import * as XLSX from 'xlsx'
import { DATA_SHEET_NAME } from './parseSheet'

const INSTRUCTIONS_SHEET_NAME = 'Instrucciones'
// Fila de ejemplo mas 5000 filas de datos.
export const TEXT_FORMAT_ROWS = 5001

const COMMON_INSTRUCTION_KEYS = [
  'keepHeaders', 'requiredMark', 'exampleRow', 'textFormat', 'longNumbers', 'maxRows', 'mergedAndHidden',
].map((name) => `import.template.${name}`)

const textCell = (value) => ({ t: 's', v: value, z: '@' })

// Las fechas quedan en formato general para que Excel las entregue como serial.
const isTextColumn = ({ key }) => !key.startsWith('fecha')

// SheetJS comunitario no guarda formato por columna, pero si el de cada celda
// aunque este vacia.
function columnCells({ key, required, example }, columnIndex, asText) {
  const address = (rowIndex) => XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })
  const header = [address(0), { t: 's', v: required ? `${key}*` : key }]
  const exampleCell = [address(1), textCell(String(example ?? ''))]
  if (!asText) return [header, exampleCell]
  const blanks = Array.from(
    { length: TEXT_FORMAT_ROWS - 1 }, (_, offset) => [address(offset + 2), textCell('')],
  )
  return [header, exampleCell, ...blanks]
}

function buildDataSheet(columns) {
  const cells = columns.flatMap((column, index) => columnCells(column, index, isTextColumn(column)))
  const lastCell = XLSX.utils.encode_cell({ r: TEXT_FORMAT_ROWS, c: columns.length - 1 })
  return {
    ...Object.fromEntries(cells),
    '!ref': `A1:${lastCell}`,
    '!cols': columns.map(({ key }) => ({ wch: Math.max(key.length + 4, 18) })),
  }
}

function buildInstructionsSheet({ columns, instructionKeys = [] }, t) {
  const label = (name) => t(`import.template.${name}`)
  const sheet = XLSX.utils.aoa_to_sheet([
    [label('title')],
    ...[...COMMON_INSTRUCTION_KEYS, ...instructionKeys].map((key) => [t(key)]),
    [],
    ['column', 'required', 'example', 'description'].map(label),
    ...columns.map(({ key, required, example, helpKey }) => [
      key, label(required ? 'yes' : 'no'), String(example ?? ''), t(helpKey),
    ]),
  ])
  return { ...sheet, '!cols': [{ wch: 22 }, { wch: 14 }, { wch: 24 }, { wch: 90 }] }
}

/**
 * Para descargarla: `XLSX.writeFile(libro, definition.templateName, { compression: true })`.
 *
 * @param {{columns: object[], instructionKeys?: string[]}} definition
 * @param {(key: string) => string} t
 * @returns {object} libro de SheetJS con las hojas `Datos` e `Instrucciones`
 */
export function buildTemplateWorkbook(definition, t) {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, buildDataSheet(definition.columns), DATA_SHEET_NAME)
  XLSX.utils.book_append_sheet(workbook, buildInstructionsSheet(definition, t), INSTRUCTIONS_SHEET_NAME)
  return workbook
}
