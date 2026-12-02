import { describe, it, expect } from 'vitest'
import {
  MAX_IMPORT_ROWS, parseLocalDateTime, groupRows, summarize, isPlaceholderCode,
} from '../shared/import/importCore.js'
import { buildInventoryImportPlan } from '../modules/wms/utils/inventoryImportPlan.js'
import { prepareInventoryScanRows } from '../modules/wms/utils/inventorySession.js'

const TZ = 'America/Mexico_City'
const HEADERS = ['operador', 'tipo']

const makeCtx = (overrides = {}) => ({
  tz: TZ,
  now: new Date('2026-12-01T18:00:00Z'),
  operators: new Map([['ana@x.com', { id: 'op-1' }], ['luis@x.com', { id: 'op-2' }]]),
  ubicaciones: new Map([['a-01', { id: 7 }], ['b-02', { id: 8 }]]),
  existingCodes: new Set(),
  ...overrides,
})

const makeRow = (n, overrides = {}) => Object.freeze({
  row: n,
  fecha_hora: '2026-04-05 10:00',
  operador: 'ana@x.com',
  tipo: 'unificado',
  ubicacion_origen: 'REC-1',
  codigo: `1234567${n}/1`,
  estado: 'ok',
  ...overrides,
})

const plan = (rows, ctx) => buildInventoryImportPlan(Object.freeze(rows), makeCtx(ctx))
const errorsOf = (result) => result.groups.flatMap((group) => group.errors)

describe('parseLocalDateTime', () => {
  it('converts local time in the zone to UTC', () => {
    expect(parseLocalDateTime('2026-04-05 23:30', TZ).toISOString()).toBe('2026-04-06T05:30:00.000Z')
  })

  it('handles local midnight, surrounding spaces and zones with DST', () => {
    expect(parseLocalDateTime(' 2026-04-05 00:00 ', TZ).toISOString()).toBe('2026-04-05T06:00:00.000Z')
    expect(parseLocalDateTime('2026-07-01 12:00', 'America/New_York').toISOString()).toBe('2026-07-01T16:00:00.000Z')
    expect(parseLocalDateTime('2026-01-01 00:15', 'Asia/Shanghai').toISOString()).toBe('2025-12-31T16:15:00.000Z')
  })

  it.each([
    '5/4/2026 9:05', '2026-02-30 10:00', '2026-13-01 10:00', '2026-04-05 24:00',
    '2026-04-05 10:60', '2026-04-05', '2026-04-05T10:00', '', null, undefined,
  ])('returns null for %s', (value) => {
    expect(parseLocalDateTime(value, TZ)).toBeNull()
  })

  it('returns null for a local time skipped by DST', () => {
    expect(parseLocalDateTime('2026-03-08 02:30', 'America/New_York')).toBeNull()
  })
})

describe('groupRows', () => {
  it('groups by referencia even across headers and days', () => {
    const groups = groupRows([
      makeRow(1, { referencia: 'X' }),
      makeRow(2, { referencia: ' X ', operador: 'luis@x.com', fecha_hora: '2026-04-06 10:00' }),
    ], HEADERS)
    expect(groups).toHaveLength(1)
    expect(groups[0].reference).toBe('X')
    expect(groups[0].rows.map((r) => r.row)).toEqual([1, 2])
  })

  it('groups unreferenced rows by header (trimmed, case-insensitive) and local day', () => {
    const groups = groupRows([
      makeRow(1),
      makeRow(2, { operador: ' ANA@X.COM ', fecha_hora: '2026-04-05 23:59' }),
      makeRow(3, { fecha_hora: '2026-04-06 00:00' }),
      makeRow(4, { tipo: 'clasificacion' }),
    ], HEADERS)
    expect(groups.map((g) => g.rows.map((r) => r.row))).toEqual([[1, 2], [3], [4]])
    expect(groups.every((g) => g.reference === null)).toBe(true)
    expect(new Set(groups.map((g) => g.key)).size).toBe(3)
  })

  it('never merges referenced rows with unreferenced ones', () => {
    const groups = groupRows([makeRow(1, { referencia: 'X' }), makeRow(2, { referencia: '  ' })], HEADERS)
    expect(groups).toHaveLength(2)
  })

  it('groups unparseable dates deterministically by their day token', () => {
    const rows = [makeRow(1, { fecha_hora: '5/4/2026 9:05' }), makeRow(2, { fecha_hora: '5/4/2026 10:00' })]
    expect(groupRows(rows, HEADERS)).toHaveLength(1)
    expect(groupRows(rows, HEADERS)[0].key).toBe(groupRows(rows, HEADERS)[0].key)
  })
})

describe('summarize', () => {
  it('counts valid records, their rows and the rejected rows', () => {
    expect(summarize([
      { valid: true, rowNumbers: [1, 2] },
      { valid: false, rowNumbers: [3, 4, 5] },
      { valid: true, rowNumbers: [6] },
    ])).toEqual({ records: 2, rows: 3, rejectedRows: 3 })
  })

  it('handles no groups', () => {
    expect(summarize([])).toEqual({ records: 0, rows: 0, rejectedRows: 0 })
  })

  it('exposes the row limit', () => {
    expect(MAX_IMPORT_ROWS).toBe(5000)
  })
})

describe('buildInventoryImportPlan errors', () => {
  it.each([
    ['REQUIRED', 'fecha_hora', { fecha_hora: '' }],
    ['REQUIRED', 'operador', { operador: ' ' }],
    ['REQUIRED', 'tipo', { tipo: undefined }],
    ['REQUIRED', 'ubicacion_origen', { ubicacion_origen: '' }],
    ['REQUIRED', 'codigo', { codigo: null }],
    ['BAD_CODE', 'codigo', { codigo: 'ABCDEFGH' }],
    ['REQUIRED', 'estado', { estado: '' }],
    ['BAD_DATE', 'fecha_hora', { fecha_hora: '2026-02-30 10:00' }],
    ['FUTURE_DATE', 'fecha_hora', { fecha_hora: '2026-12-01 12:01' }],
    ['UNKNOWN_OPERATOR', 'operador', { operador: 'nadie@x.com' }],
    ['BAD_TYPE', 'tipo', { tipo: 'mixto' }],
    ['BAD_STATUS', 'estado', { estado: 'blocked' }],
    ['UNKNOWN_UBICACION', 'ubicacion_destino', { ubicacion_destino: 'Z-99' }],
  ])('reports %s on %s', (code, field, overrides) => {
    const result = plan([makeRow(1, overrides)])
    expect(errorsOf(result)).toEqual([{ row: 1, field, code }])
    expect(result.groups[0].valid).toBe(false)
    expect(result.groups[0].record).toBeNull()
  })

  it('accepts a date equal to now', () => {
    expect(plan([makeRow(1, { fecha_hora: '2026-12-01 12:00' })]).groups[0].valid).toBe(true)
  })

  it('flags every occurrence after the first across the whole file', () => {
    const result = plan([
      makeRow(1, { codigo: '12345678/1' }),
      makeRow(2, { codigo: ' 12345678&1 ', referencia: 'B' }),
      makeRow(3, { codigo: '12345678/1', referencia: 'C' }),
    ])
    expect(errorsOf(result)).toEqual([
      { row: 2, field: 'codigo', code: 'DUPLICATE_IN_FILE' },
      { row: 3, field: 'codigo', code: 'DUPLICATE_IN_FILE' },
    ])
    expect(result.groups.map((g) => g.valid)).toEqual([true, false, false])
  })

  it('keeps the first occurrence clean even if row numbers repeat', () => {
    const result = plan([
      makeRow(1, { codigo: '12345678/1', referencia: 'A' }),
      makeRow(1, { codigo: '12345678/1', referencia: 'B' }),
    ])
    expect(result.groups.map((g) => g.valid)).toEqual([true, false])
  })

  it('allows the same code on different days of one file', () => {
    const result = plan([
      makeRow(1, { codigo: '12345678/1', referencia: 'A' }),
      makeRow(2, { codigo: '12345678/1', referencia: 'B', fecha_hora: '2026-04-06 10:00' }),
    ])
    expect(result.groups.map((g) => g.valid)).toEqual([true, true])
  })

  it('flags a secondary code repeated the same day, but not a row repeating itself', () => {
    const result = plan([
      makeRow(1, { codigo: '12345678/1', codigo_2: '12345678/1', referencia: 'A' }),
      makeRow(2, { codigo: '22222222/1', codigo_2: '12345678/1', referencia: 'B' }),
    ])
    expect(errorsOf(result)).toEqual([{ row: 2, field: 'codigo_2', code: 'DUPLICATE_IN_FILE' }])
  })

  it('does not report empty codes as duplicates', () => {
    const codes = errorsOf(plan([makeRow(1, { codigo: '' }), makeRow(2, { codigo: '' })])).map((e) => e.code)
    expect(codes).toEqual(['REQUIRED', 'REQUIRED'])
  })

  it('reports ALREADY_REGISTERED comparing normalized codes', () => {
    const result = plan(
      [makeRow(1, { codigo: '12345678&1' })],
      { existingCodes: new Set(['2026-04-05|12345678/1']) }
    )
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo', code: 'ALREADY_REGISTERED' }])
  })

  it('never compares referencia with registered codes', () => {
    const result = plan(
      [makeRow(1, { referencia: '99999999/1' })],
      { existingCodes: new Set(['99999999/1']) }
    )
    expect(result.groups[0].valid).toBe(true)
  })

  it.each([
    ['operador', 'luis@x.com'],
    ['tipo', 'clasificacion'],
    ['ubicacion_origen', 'REC-2'],
    ['ubicacion_destino', 'B-02'],
  ])('reports MIXED_HEADER when %s differs inside a referencia', (field, value) => {
    const result = plan([
      makeRow(1, { referencia: 'X', ubicacion_destino: 'A-01' }),
      makeRow(2, { referencia: 'X', ubicacion_destino: 'A-01', [field]: value }),
    ])
    expect(errorsOf(result)).toEqual([{ row: 2, field, code: 'MIXED_HEADER' }])
    expect(result.groups[0].valid).toBe(false)
  })

  it('does not treat case or spacing as a mixed header', () => {
    const result = plan([
      makeRow(1, { referencia: 'X' }),
      makeRow(2, { referencia: 'X', operador: ' Ana@X.com', ubicacion_origen: 'rec-1 ', tipo: 'UNIFICADO' }),
    ])
    expect(result.groups[0].valid).toBe(true)
  })
})

describe('buildInventoryImportPlan records', () => {
  it('forms one group from two rows sharing referencia X', () => {
    const result = plan([makeRow(1, { referencia: 'X' }), makeRow(2, { referencia: 'X' })])
    expect(result.groups).toHaveLength(1)
    expect(result.groups[0]).toMatchObject({ reference: 'X', valid: true, errors: [], rowNumbers: [1, 2] })
  })

  it('splits unreferenced rows by day and by destination', () => {
    expect(plan([makeRow(1), makeRow(2)]).groups).toHaveLength(1)
    expect(plan([makeRow(1), makeRow(2, { fecha_hora: '2026-04-06 10:00' })]).groups).toHaveLength(2)
    expect(plan([makeRow(1), makeRow(2, { ubicacion_destino: 'A-01' })]).groups).toHaveLength(2)
  })

  it('rejects only the group holding the bad row', () => {
    const result = plan([
      makeRow(1, { referencia: 'A' }),
      makeRow(2, { referencia: 'A', estado: 'x' }),
      makeRow(3, { referencia: 'B' }),
    ])
    expect(result.groups.map((g) => g.valid)).toEqual([false, true])
    expect(result.summary).toEqual({ records: 1, rows: 1, rejectedRows: 2 })
  })

  it('builds the record with translated statuses and scan shape', () => {
    const result = plan([
      makeRow(1, {
        referencia: 'X', codigo: ' 12345678&1 ', codigo_2: ' SN-9 ', estado: 'OK',
        ubicacion_destino: ' a-01 ', notas: 'fragil', tipo: 'Clasificacion',
      }),
      makeRow(2, { referencia: 'X', estado: 'bloqueado', ubicacion_destino: 'A-01', notas: 'fragil', tipo: 'clasificacion' }),
      makeRow(3, { referencia: 'X', estado: 'no_wms', ubicacion_destino: 'A-01', notas: 'revisar', tipo: 'clasificacion' }),
    ])
    const { record } = result.groups[0]
    expect(record).toMatchObject({
      scanType: 'clasificacion', operatorId: 'op-1', originLocation: 'REC-1',
      ubicacionId: 7, notes: 'fragil; revisar',
    })
    expect(record.scans[0]).toEqual({
      scanned_code: '12345678&1', normalized_code: '12345678/1', code2: 'SN-9',
      scan_status: 'ok', scanned_at: '2026-04-05T16:00:00.000Z',
      sku: null, product_name: null, cell_no: null, was_swapped: false,
    })
    expect(record.scans.map((s) => s.scan_status)).toEqual(['ok', 'blocked', 'nowms'])
    expect(() => prepareInventoryScanRows(record.scans, record.scans[0].scanned_at)).not.toThrow()
  })

  it('uses null for absent optional values', () => {
    const { record } = plan([makeRow(1)]).groups[0]
    expect(record).toMatchObject({ ubicacionId: null, notes: null })
    expect(record.scans[0].code2).toBeNull()
  })

  it('accepts numeric cell values and returns an empty plan for no rows', () => {
    const result = plan([makeRow(1, { codigo: 123456789, referencia: 5 })])
    expect(result.groups[0].reference).toBe('5')
    expect(result.groups[0].record.scans[0].scanned_code).toBe('123456789')
    expect(plan([])).toEqual({ groups: [], summary: { records: 0, rows: 0, rejectedRows: 0 } })
  })
})

describe('buildInventoryImportPlan undated rows without referencia', () => {
  const badDate = (row) => ({ row, field: 'fecha_hora', code: 'BAD_DATE' })

  it('invalidates every unreferenced group with the same header, on any day', () => {
    const result = plan([
      makeRow(1),
      makeRow(2, { fecha_hora: '2026-04-06 10:00', operador: ' ANA@X.COM ' }),
      makeRow(3, { fecha_hora: '5/4/2026 9:05', ubicacion_origen: 'rec-1 ' }),
    ])
    expect(result.groups.map((g) => g.errors)).toEqual([[badDate(3)], [badDate(3)], [badDate(3)]])
    expect(result.groups.every((g) => !g.valid && g.record === null)).toBe(true)
    expect(result.summary).toEqual({ records: 0, rows: 0, rejectedRows: 3 })
  })

  it('leaves referenced groups and other headers untouched', () => {
    const result = plan([
      makeRow(1, { fecha_hora: 'ayer' }),
      makeRow(2, { referencia: 'X' }),
      makeRow(3, { ubicacion_origen: 'REC-2' }),
      makeRow(4, { ubicacion_destino: 'A-01' }),
    ])
    expect(result.groups.map((g) => g.valid)).toEqual([false, true, true, true])
  })

  it('does not spread from a bad date inside a referencia', () => {
    const result = plan([makeRow(1, { referencia: 'X', fecha_hora: 'ayer' }), makeRow(2)])
    expect(result.groups.map((g) => g.valid)).toEqual([false, true])
  })

  it('spreads from an empty date, keeping REQUIRED on its own group', () => {
    const result = plan([makeRow(1, { fecha_hora: '' }), makeRow(2)])
    expect(result.groups.map((g) => g.errors)).toEqual([
      [{ row: 1, field: 'fecha_hora', code: 'REQUIRED' }],
      [badDate(1)],
    ])
  })

  it('keeps the error count linear when every date is unparseable', () => {
    const rows = [1, 2, 3, 4].map((n) => makeRow(n, { fecha_hora: `2026-04-05T10:0${n}` }))
    expect(plan(rows).groups.map((g) => g.errors)).toEqual([
      [badDate(1)],
      [badDate(2), badDate(1)],
      [badDate(3), badDate(1)],
      [badDate(4), badDate(1)],
    ])
  })
})

describe('placeholder codes', () => {
  const PLACEHOLDERS = [
    '#N/A', '#REF!', '#VALUE!', '#DIV/0!', '#NAME?', '#NUM!', '#NULL!',
    'N/A', 'NA', 'NULL', 'NONE', '-', '0', ' #n/a ', 'none', 0,
  ]

  it.each(PLACEHOLDERS)('rejects %j in codigo with BAD_CODE', (codigo) => {
    expect(isPlaceholderCode(codigo)).toBe(true)
    const result = plan([makeRow(1, { codigo })])
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo', code: 'BAD_CODE' }])
  })

  it.each(PLACEHOLDERS)('rejects %j in codigo_2 with BAD_CODE', (codigo2) => {
    const result = plan([makeRow(1, { codigo_2: codigo2 })])
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo_2', code: 'BAD_CODE' }])
  })

  it('reports repeated placeholders as BAD_CODE, not as duplicates', () => {
    const codes = errorsOf(plan([makeRow(1, { codigo: '#N/A' }), makeRow(2, { codigo: '#N/A' })]))
    expect(codes.map((e) => e.code)).toEqual(['BAD_CODE', 'BAD_CODE'])
  })

  it.each(['', '  ', undefined, '00', 'NA-123456', '123450'])('accepts %j as not a placeholder', (value) => {
    expect(isPlaceholderCode(value)).toBe(false)
  })
})

describe('capture fields', () => {
  it('carries sku, product_name, cell_no and was_swapped into the stored scan rows', () => {
    const { record } = plan([
      makeRow(1, { sku: ' SKU-1 ', product_name: 'Caja', cell_no: 'C-01', was_swapped: '1' }),
      makeRow(2, { sku: '', was_swapped: '' }),
    ]).groups[0]
    const stored = prepareInventoryScanRows(record.scans, record.scans[0].scanned_at)
    expect(stored[0]).toMatchObject({ sku: 'SKU-1', product_name: 'Caja', cell_no: 'C-01', was_swapped: true })
    expect(stored[1]).toMatchObject({ sku: null, product_name: null, cell_no: null, was_swapped: false })
  })

  it('caps the length of the text fields and only accepts 1 as swapped', () => {
    const long = 'x'.repeat(2000)
    const { record } = plan([
      makeRow(1, { sku: long, product_name: long, cell_no: long, was_swapped: 'false' }),
    ]).groups[0]
    const [scan] = record.scans
    expect([scan.sku.length, scan.product_name.length, scan.cell_no.length]).toEqual([200, 500, 100])
    expect(scan.was_swapped).toBe(false)
  })
})
