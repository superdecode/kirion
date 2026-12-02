import { afterEach, describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { cellToText, readWorkbook, rowsFromWorkbook } from './parseSheet'
import { buildTemplateWorkbook, TEXT_FORMAT_ROWS } from './buildTemplate'

const columns = [
  { key: 'referencia', required: false, example: 'EJEMPLO', helpKey: 'h.referencia' },
  { key: 'fecha_hora', required: true, example: '2026-12-01 09:30', helpKey: 'h.fecha' },
  { key: 'codigo', required: true, example: '00123-1', helpKey: 'h.codigo' },
  { key: 'ubicacion_origen', required: true, example: 'A-01', helpKey: 'h.ubicacion' },
  { key: 'notas', required: false, example: '', helpKey: 'h.notas' },
]
const definition = { templateName: 'plantilla.xlsx', columns, instructionKeys: ['extra.rule'] }
const t = (key) => `t:${key}`

const bytes = (text, { bom = false } = {}) => {
  const body = new TextEncoder().encode(text)
  return new Uint8Array([...(bom ? [0xef, 0xbb, 0xbf] : []), ...body]).buffer
}
const toBuffer = (workbook, bookType = 'xlsx') => XLSX.write(workbook, { type: 'array', bookType })
const bookOf = (sheet, name = 'Datos') => {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, name)
  return workbook
}
const originalTz = process.env.TZ
const ZONES = ['UTC', 'America/Mexico_City', 'Asia/Shanghai', 'America/Santiago', 'Pacific/Kiritimati']
afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})

describe('test setup', () => {
  it('really changes the timezone, otherwise the zone loops prove nothing', () => {
    const offsets = ['UTC', 'Asia/Shanghai', 'America/Mexico_City'].map((zone) => {
      process.env.TZ = zone
      return new Date(2026, 0, 1).getTimezoneOffset()
    })
    expect(offsets).toEqual([0, -480, 360])
  })
})

describe('cellToText', () => {
  it('keeps text intact, including leading zeros', () => {
    expect(cellToText('00123', 'codigo')).toEqual({ text: '00123', error: null })
    expect(cellToText('  A-01 ', 'codigo')).toEqual({ text: 'A-01', error: null })
  })

  it('turns empty values into empty text', () => {
    expect(cellToText(null, 'notas')).toEqual({ text: '', error: null })
    expect(cellToText(undefined, 'notas')).toEqual({ text: '', error: null })
  })

  it('flags numbers whose digits Excel cannot keep', () => {
    // eslint-disable-next-line no-loss-of-precision
    expect(cellToText(9007199254740993, 'codigo')).toEqual({ text: '', error: 'UNSAFE_NUMBER' })
    // 16 digits: still a safe integer, but Excel already replaced the last digit with 0.
    expect(cellToText(1234567890123450, 'codigo')).toEqual({ text: '', error: 'UNSAFE_NUMBER' })
  })

  it('accepts numbers that keep every digit', () => {
    expect(cellToText(123456789012345, 'codigo')).toEqual({ text: '123456789012345', error: null })
    expect(cellToText(12.5, 'peso_kg')).toEqual({ text: '12.5', error: null })
  })

  it('converts Excel date serials without timezone shift', () => {
    for (const zone of ZONES) {
      process.env.TZ = zone
      expect(cellToText(46357.5, 'fecha_hora').text).toBe('2026-12-01 12:00')
      expect(cellToText(46357.5, 'fecha_salida').text).toBe('2026-12-01 12:00')
      expect(cellToText(46357 + (2 * 60 + 30) / 1440, 'fecha_hora').text).toBe('2026-12-01 02:30')
    }
  })

  it('drops seconds and absorbs floating point error', () => {
    expect(cellToText(46357 + (12 * 3600 + 59) / 86400, 'fecha_hora').text).toBe('2026-12-01 12:00')
    expect(cellToText(46357.4999999999, 'fecha_hora').text).toBe('2026-12-01 12:00')
  })

  it('does not read arbitrary numbers as dates', () => {
    expect(cellToText(5, 'fecha_hora').text).toBe('5')
    expect(cellToText(20261201, 'fecha_hora').text).toBe('20261201')
    expect(cellToText(46357.5, 'codigo').text).toBe('46357.5')
  })
})

describe('readWorkbook with CSV', () => {
  const csv = [
    'codigo,fecha_hora,ubicacion_origen,notas',
    '00123,03/04/2026 10:00,Ubicación 中文,1E5',
    '9007199254740993,2026-12-01 12:00,TRUE,=1+1',
  ].join('\r\n')

  it.each([[false], [true]])('keeps every cell as the written text (BOM: %s)', (bom) => {
    const { rows, missingColumns, errors } = rowsFromWorkbook(readWorkbook(bytes(csv, { bom })), columns)
    expect(missingColumns).toEqual([])
    expect(errors).toEqual([])
    expect(rows).toEqual([
      { row: 2, referencia: '', fecha_hora: '03/04/2026 10:00', codigo: '00123', ubicacion_origen: 'Ubicación 中文', notas: '1E5' },
      { row: 3, referencia: '', fecha_hora: '2026-12-01 12:00', codigo: '9007199254740993', ubicacion_origen: 'TRUE', notas: '=1+1' },
    ])
  })

  it('reads semicolon separated and UTF-16 files', () => {
    const semicolon = rowsFromWorkbook(readWorkbook(bytes('codigo;notas\n007;a\n')), columns)
    expect(semicolon.rows[0]).toMatchObject({ codigo: '007', notas: 'a' })

    const text = 'codigo\tnotas\n007\t中文\n'
    const utf16 = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')]).buffer
    expect(rowsFromWorkbook(readWorkbook(utf16), columns).rows[0]).toMatchObject({ codigo: '007', notas: '中文' })
  })

  it('rejects a CSV that is not UTF-8 instead of corrupting accents', () => {
    const latin1 = new Uint8Array(Buffer.from('codigo,notas\n1,Ubicación\n', 'latin1')).buffer
    expect(() => readWorkbook(latin1)).toThrow(expect.objectContaining({ code: 'BAD_ENCODING' }))
  })

  it('rejects markup files and corrupt workbooks', () => {
    expect(() => readWorkbook(bytes('<html><table></table></html>')))
      .toThrow(expect.objectContaining({ code: 'UNREADABLE_FILE' }))
    expect(() => readWorkbook(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]).buffer))
      .toThrow(expect.objectContaining({ code: 'UNREADABLE_FILE' }))
    expect(() => readWorkbook(new ArrayBuffer(0)))
      .toThrow(expect.objectContaining({ code: 'UNREADABLE_FILE' }))
  })
})

describe('readWorkbook with Excel files', () => {
  const sheet = () => ({
    A1: { t: 's', v: 'fecha_hora' }, B1: { t: 's', v: 'codigo' },
    A2: { t: 'n', v: 46357.5, z: 'yyyy-mm-dd hh:mm' }, B2: { t: 's', v: '00123' },
    '!ref': 'A1:B2',
  })

  it.each(['xlsx', 'biff8'])('keeps the wall clock of date cells in %s', (bookType) => {
    const buffer = toBuffer(bookOf(sheet()), bookType)
    for (const zone of ZONES) {
      process.env.TZ = zone
      expect(rowsFromWorkbook(readWorkbook(buffer), columns).rows[0])
        .toMatchObject({ row: 2, fecha_hora: '2026-12-01 12:00', codigo: '00123' })
    }
  })

  it('honors the 1904 date system', () => {
    const workbook = bookOf({ ...sheet(), A2: { t: 'n', v: 46357.5 - 1462, z: 'yyyy-mm-dd hh:mm' } })
    const buffer = toBuffer({ ...workbook, Workbook: { WBProps: { date1904: true } } })
    expect(rowsFromWorkbook(readWorkbook(buffer), columns).rows[0].fecha_hora).toBe('2026-12-01 12:00')
  })

  it('rejects ISO date cells, which SheetJS would shift by the browser offset', () => {
    const zip = XLSX.CFB.read(new Uint8Array(toBuffer(bookOf(sheet()))), { type: 'array' })
    const entry = XLSX.CFB.find(zip, '/xl/worksheets/sheet1.xml')
    const xml = Buffer.from(entry.content).toString()
      .replace(/<c r="A2"[^>]*>.*?<\/c>/, '<c r="A2" t="d"><v>2026-12-01T12:00:00</v></c>')
    entry.content = Buffer.from(xml)
    entry.size = entry.content.length
    const buffer = XLSX.CFB.write(zip, { fileType: 'zip', type: 'array' })
    expect(() => readWorkbook(new Uint8Array(buffer).buffer))
      .toThrow(expect.objectContaining({ code: 'ISO_DATE_CELLS' }))
  })
})

describe('rowsFromWorkbook', () => {
  const fromAoa = (aoa, name) => rowsFromWorkbook(bookOf(XLSX.utils.aoa_to_sheet(aoa), name), columns)

  it('matches headers ignoring case, accents, spaces and the asterisk', () => {
    const { rows, missingColumns } = fromAoa([
      [' Fecha_Hora* ', 'CÓDIGO *', 'Ubicacion_Origen*', 'otra'],
      ['2026-12-01 09:00', 'X1', 'A', 'ignorada'],
    ])
    expect(missingColumns).toEqual([])
    expect(rows).toEqual([
      { row: 2, referencia: '', fecha_hora: '2026-12-01 09:00', codigo: 'X1', ubicacion_origen: 'A', notas: '' },
    ])
  })

  it('reports only the absent required columns', () => {
    expect(fromAoa([['codigo'], ['X1']]).missingColumns).toEqual(['fecha_hora', 'ubicacion_origen'])
  })

  it('skips empty and example rows and keeps file row numbers', () => {
    const { rows } = fromAoa([
      ['referencia', 'codigo'], ['EJEMPLO', 'demo'], ['', ''], ['R1', 'X1'], [null, '   '], ['', 'X2'],
    ])
    expect(rows.map((r) => [r.row, r.codigo])).toEqual([[4, 'X1'], [6, 'X2']])
  })

  it('counts row numbers from the top of the sheet when the data starts lower', () => {
    const sheet = { B3: { t: 's', v: 'codigo' }, B4: { t: 's', v: 'X1' }, '!ref': 'B3:B4' }
    expect(rowsFromWorkbook(bookOf(sheet), columns).rows[0].row).toBe(4)
  })

  it('reports unsafe numbers by row and leaves the cell empty', () => {
    const { rows, errors } = fromAoa([['codigo', 'notas'], [1234567890123450, 'n']])
    expect(errors).toEqual([{ row: 2, field: 'codigo', code: 'UNSAFE_NUMBER' }])
    expect(rows[0]).toMatchObject({ row: 2, codigo: '', notas: 'n' })
  })

  it('prefers the Datos sheet and ignores unknown columns', () => {
    const workbook = bookOf(XLSX.utils.aoa_to_sheet([['otra']]), 'Instrucciones')
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['codigo'], ['X1']]), 'Datos')
    expect(rowsFromWorkbook(workbook, columns).rows).toHaveLength(1)
  })

  it('handles an empty sheet', () => {
    expect(fromAoa([])).toEqual({ rows: [], errors: [], missingColumns: ['fecha_hora', 'codigo', 'ubicacion_origen'] })
  })
})

describe('cells that SheetJS would silently drop or rewrite', () => {
  const header = {
    B3: { t: 's', v: 'fecha_hora' }, C3: { t: 's', v: 'codigo' },
    D3: { t: 's', v: 'ubicacion_origen' }, E3: { t: 's', v: 'notas' },
  }
  const parsed = (cells, bookType = 'xlsx') => rowsFromWorkbook(
    readWorkbook(toBuffer(bookOf({ ...header, ...cells, '!ref': 'B3:F5' }), bookType)), columns,
  )

  it.each(['xlsx', 'biff8'])('reports Excel error cells by row and column in %s', (bookType) => {
    const { rows, errors } = parsed({
      C4: { t: 's', v: 'X1' }, E4: { t: 'e', v: 0x2a },
      B5: { t: 'e', v: 0x07 }, F5: { t: 'e', v: 0x2a },
    }, bookType)
    expect(errors).toEqual([
      { row: 4, field: 'notas', code: 'CELL_ERROR' },
      { row: 5, field: 'fecha_hora', code: 'CELL_ERROR' },
    ])
    // A row whose only content is an error still counts; unmapped columns do not.
    expect(rows.map((r) => [r.row, r.codigo, r.notas])).toEqual([[4, 'X1', ''], [5, '', '']])
  })

  it('reports formulas saved without a cached value', () => {
    const { rows, errors } = parsed({ C4: { t: 'n', f: '1+1' } })
    expect(errors).toEqual([{ row: 4, field: 'codigo', code: 'CELL_ERROR' }])
    expect(rows).toHaveLength(1)
  })

  it('keeps the cached value of a formula and ignores formatted blank cells', () => {
    const { rows, errors } = parsed({ C4: { t: 'n', v: 2, f: '1+1' }, C5: { t: 'z', z: '000' } })
    expect(errors).toEqual([])
    expect(rows.map((r) => r.codigo)).toEqual(['2'])
  })

  it.each(['xlsx', 'biff8'])('keeps the zeros shown by an all-zeros number format in %s', (bookType) => {
    const { rows, errors } = parsed({
      B4: { t: 'n', v: 46357.5, z: '0' },
      C4: { t: 'n', v: 123, z: '000000' },
      D4: { t: 'n', v: 12.7, z: '000' },
      E4: { t: 'n', v: 5, z: '0.00' },
    }, bookType)
    expect(errors).toEqual([])
    expect(rows[0]).toMatchObject({
      fecha_hora: '2026-12-01 12:00', codigo: '000123', ubicacion_origen: '12.7', notas: '5',
    })
  })

  it('applies the unsafe number guard before the padded text', () => {
    const { rows, errors } = parsed({ C4: { t: 'n', v: 1234567890123450, z: '0000000000000000' } })
    expect(errors).toEqual([{ row: 4, field: 'codigo', code: 'UNSAFE_NUMBER' }])
    expect(rows[0].codigo).toBe('')
  })
})

describe('sheet and header checks', () => {
  const sheetOf = (aoa) => XLSX.utils.aoa_to_sheet(aoa)
  const twoSheets = (first, second) => {
    const workbook = bookOf(sheetOf([['codigo'], ['X1']]), first)
    XLSX.utils.book_append_sheet(workbook, sheetOf([['codigo'], ['X2']]), second)
    return workbook
  }

  it.each(['datos', ' DATOS ', 'Da tos'])('finds the data sheet named "%s"', (name) => {
    const { rows, errors } = rowsFromWorkbook(twoSheets('Otra', name), columns)
    expect(errors).toEqual([])
    expect(rows.map((r) => r.codigo)).toEqual(['X2'])
  })

  it('does not guess a sheet when there are several and none is Datos', () => {
    expect(rowsFromWorkbook(twoSheets('Hoja1', 'Hoja2'), columns)).toEqual({
      rows: [], missingColumns: [], errors: [{ row: null, field: null, code: 'MISSING_DATA_SHEET' }],
    })
  })

  it('reads the only sheet whatever its name', () => {
    expect(rowsFromWorkbook(bookOf(sheetOf([['codigo'], ['X1']]), 'Hoja1'), columns).rows).toHaveLength(1)
  })

  it('rejects repeated recognized headers instead of picking one', () => {
    const sheet = sheetOf([['codigo', 'notas', 'Código*', 'otra', 'otra'], ['X1', 'n', 'X2', 'a', 'b']])
    const { rows, errors } = rowsFromWorkbook(bookOf(sheet), columns)
    expect(errors).toEqual([{ row: 1, field: 'codigo', code: 'DUPLICATE_COLUMN' }])
    expect(rows).toEqual([])
  })
})

describe('buildTemplateWorkbook', () => {
  const written = () => {
    const buffer = XLSX.write(buildTemplateWorkbook(definition, t), { type: 'array', bookType: 'xlsx', compression: true })
    return { buffer, back: XLSX.read(buffer, { type: 'array', cellNF: true }) }
  }

  it('has a data sheet with marked headers and an instructions sheet', () => {
    const { back } = written()
    expect(back.SheetNames).toEqual(['Datos', 'Instrucciones'])
    const [header, example] = XLSX.utils.sheet_to_json(back.Sheets.Datos, { header: 1 })
    expect(header).toEqual(['referencia', 'fecha_hora*', 'codigo*', 'ubicacion_origen*', 'notas'])
    expect(example.slice(0, 4)).toEqual(['EJEMPLO', '2026-12-01 09:30', '00123-1', 'A-01'])
  })

  it('persists the text format of empty cells for 5000 data rows after the example', () => {
    const { back } = written()
    expect(TEXT_FORMAT_ROWS).toBeGreaterThanOrEqual(5001)
    for (const column of ['A', 'C', 'D', 'E']) {
      expect(back.Sheets.Datos[`${column}2`].z).toBe('@')
      expect(back.Sheets.Datos[`${column}${TEXT_FORMAT_ROWS + 1}`].z).toBe('@')
    }
    // Date cells stay general so Excel dates arrive as serials.
    expect(back.Sheets.Datos.B3).toBeUndefined()
  })

  it('lists the common rules, the module rules and every column', () => {
    const { back } = written()
    const text = XLSX.utils.sheet_to_json(back.Sheets.Instrucciones, { header: 1 }).flat().join('\n')
    for (const expected of ['t:import.template.exampleRow', 't:import.template.textFormat', 't:import.template.mergedAndHidden', 't:extra.rule', ...columns.map((c) => `t:${c.helpKey}`)]) {
      expect(text).toContain(expected)
    }
  })

  it('imports nothing when the template is uploaded unchanged', () => {
    const { buffer } = written()
    expect(rowsFromWorkbook(readWorkbook(buffer), columns)).toEqual({ rows: [], errors: [], missingColumns: [] })
  })
})

describe('readWorkbook truncation', () => {
  const header = ['referencia', 'fecha_hora', 'codigo', 'ubicacion_origen', 'notas']
  // Una fila vacia cada 50: las vacias cuentan para el tope de sheetRows pero no son datos.
  const withBlanks = (n) => Array.from({ length: n + Math.ceil(n / 50) }, (_, i) => (
    i % 51 === 50 ? ['', '', '', '', ''] : [`R${i}`, '2026-12-01 09:30', `C-${i}`, 'A-01', '']
  ))

  it('rejects an xlsx whose blank rows push data past sheetRows', () => {
    const sheet = XLSX.utils.aoa_to_sheet([header, ...withBlanks(4980)])
    expect(() => readWorkbook(toBuffer(bookOf(sheet)))).toThrow(expect.objectContaining({ code: 'TOO_MANY_ROWS' }))
  })

  it('rejects a csv whose blank rows push data past sheetRows', () => {
    const csv = [header, ...withBlanks(4980)].map((r) => r.join(',')).join('\n')
    expect(() => readWorkbook(bytes(csv))).toThrow(expect.objectContaining({ code: 'TOO_MANY_ROWS' }))
  })

  it('accepts a file that fits, blank rows included', () => {
    const sheet = XLSX.utils.aoa_to_sheet([header, ...withBlanks(100)])
    expect(rowsFromWorkbook(readWorkbook(toBuffer(bookOf(sheet))), columns).rows.length).toBe(100)
  })
})

describe('rowsFromWorkbook TOO_LONG', () => {
  const limited = columns.map((c) => (c.key === 'codigo' ? { ...c, maxLength: 5 } : c))
  const book = (code) => readWorkbook(toBuffer(bookOf(XLSX.utils.aoa_to_sheet([
    ['referencia', 'fecha_hora', 'codigo', 'ubicacion_origen', 'notas'],
    ['', '2026-12-01 09:30', code, 'A-01', ''],
  ]))))

  it('reports row and field when a cell exceeds the column limit', () => {
    const { errors } = rowsFromWorkbook(book('123456'), limited)
    expect(errors).toEqual([{ row: 2, field: 'codigo', code: 'TOO_LONG' }])
  })

  it('accepts a value exactly at the limit', () => {
    expect(rowsFromWorkbook(book('12345'), limited).errors).toEqual([])
  })
})

describe('readWorkbook sheetRows', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => [`R${i}`, '2026-12-01 09:30', `C-${i}`, 'A-01', ''])
  const header = ['referencia', 'fecha_hora', 'codigo', 'ubicacion_origen', 'notas']

  it('refuses xlsx rows past the limit instead of dropping them', () => {
    const sheet = XLSX.utils.aoa_to_sheet([header, ...many(200)])
    expect(() => readWorkbook(toBuffer(bookOf(sheet)), { sheetRows: 20 })).toThrow(expect.objectContaining({ code: 'TOO_MANY_ROWS' }))
  })

  it('refuses csv rows past the limit instead of dropping them', () => {
    const csv = [header, ...many(200)].map((r) => r.join(',')).join('\n')
    expect(() => readWorkbook(bytes(csv), { sheetRows: 20 })).toThrow(expect.objectContaining({ code: 'TOO_MANY_ROWS' }))
  })

  it('by default reports TOO_MANY_ROWS for more than the import maximum', () => {
    const sheet = XLSX.utils.aoa_to_sheet([header, ...many(5100)])
    expect(() => readWorkbook(toBuffer(bookOf(sheet)))).toThrow(expect.objectContaining({ code: 'TOO_MANY_ROWS' }))
  })
})
