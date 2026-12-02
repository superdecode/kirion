import { describe, it, expect } from 'vitest'
import { buildDropscanImportPlan } from '../modules/dropscan/utils/dropscanImportPlan.js'

const TZ = 'America/Mexico_City'

const makeCtx = (overrides = {}) => ({
  tz: TZ,
  now: new Date('2026-12-02T20:00:00Z'),
  operators: new Map([['ana@x.com', { id: 5, name: 'Ana Lopez' }], ['luis@x.com', { id: 6, name: 'Luis Paz' }]]),
  empresas: new Map([['acme', [{ id: 1, name: 'Acme' }]], ['dup', [{ id: 8, name: 'Dup' }, { id: 9, name: 'DUP' }]]]),
  canales: new Map([['mercado libre', [{ id: 2, name: 'Mercado Libre' }]], ['tienda', [{ id: 3, name: 'Tienda' }]]]),
  existingCodes: new Set(),
  guiasPerTarima: 100,
  ...overrides,
})

const makeRow = (n, overrides = {}) => Object.freeze({
  row: n,
  referencia: '',
  empresa: 'Acme',
  canal: 'Mercado Libre',
  fecha_hora: '2026-12-01 10:00',
  operador: 'Ana@X.com',
  codigo_guia: `GUIA${n}`,
  ...overrides,
})

const plan = (rows, ctx) => buildDropscanImportPlan(Object.freeze(rows), makeCtx(ctx))
const errorsOf = (result) => result.groups.flatMap((group) => group.errors)

describe('grouping and record', () => {
  it('groups by referencia and sorts the guias by date then row', () => {
    const result = plan([
      makeRow(1, { referencia: 'R', fecha_hora: '2026-12-01 11:00', peso_kg: '2,5' }),
      makeRow(2, { referencia: 'R', fecha_hora: '2026-12-01 10:00', peso_kg: 3 }),
      makeRow(3, { referencia: 'R', fecha_hora: '2026-12-01 10:00' }),
    ])
    expect(result.groups).toHaveLength(1)
    const [group] = result.groups
    expect(group).toMatchObject({ reference: 'R', rowNumbers: [1, 2, 3], valid: true, errors: [] })
    expect(group.record).toMatchObject({
      empresaId: 1, empresaName: 'Acme', canalId: 2, canalName: 'Mercado Libre', operatorId: 5, operatorName: 'Ana Lopez',
    })
    expect(group.record.tarimas).toHaveLength(1)
    expect(group.record.tarimas[0].guias).toEqual([
      { row: 2, code: 'GUIA2', scannedAt: '2026-12-01T16:00:00.000Z', peso: 3 },
      { row: 3, code: 'GUIA3', scannedAt: '2026-12-01T16:00:00.000Z', peso: null },
      { row: 1, code: 'GUIA1', scannedAt: '2026-12-01T17:00:00.000Z', peso: 2.5 },
    ])
  })

  it('without referencia groups by empresa, canal, operador and local day', () => {
    const result = plan([
      makeRow(1), makeRow(2),
      makeRow(3, { fecha_hora: '2026-12-01 22:00' }),
      makeRow(4, { fecha_hora: '2026-12-02 08:00' }),
      makeRow(5, { canal: 'Tienda' }),
      makeRow(6, { operador: 'luis@x.com' }),
    ])
    expect(result.groups.map((g) => g.rowNumbers)).toEqual([[1, 2, 3], [4], [5], [6]])
    expect(result.groups.every((g) => g.reference === null && g.valid)).toBe(true)
  })

  it('matches empresa, canal and operador without case or surrounding spaces', () => {
    const [group] = plan([makeRow(1, { empresa: '  ACME ', canal: 'mercado libre', operador: ' ANA@x.com' })]).groups
    expect(group.valid).toBe(true)
  })
})

describe('row validation', () => {
  it.each(['empresa', 'canal', 'fecha_hora', 'operador', 'codigo_guia'])('requires %s', (field) => {
    const result = plan([makeRow(1, { [field]: '  ' })])
    expect(errorsOf(result)).toContainEqual({ row: 1, field, code: 'REQUIRED' })
    expect(result.groups[0].valid).toBe(false)
  })

  it('rejects unknown and ambiguous empresa, unknown canal and operator', () => {
    const errors = errorsOf(plan([
      makeRow(1, { empresa: 'Nope', referencia: 'A' }),
      makeRow(2, { empresa: 'dup', referencia: 'B' }),
      makeRow(3, { canal: 'Nope', referencia: 'C' }),
      makeRow(4, { operador: 'no@x.com', referencia: 'D' }),
    ]))
    expect(errors).toEqual([
      { row: 1, field: 'empresa', code: 'UNKNOWN_EMPRESA' },
      { row: 2, field: 'empresa', code: 'AMBIGUOUS_EMPRESA' },
      { row: 3, field: 'canal', code: 'UNKNOWN_CANAL' },
      { row: 4, field: 'operador', code: 'UNKNOWN_OPERATOR' },
    ])
  })

  it('rejects bad, future and impossible dates', () => {
    const errors = errorsOf(plan([
      makeRow(1, { referencia: 'A', fecha_hora: '1/12/2026' }),
      makeRow(2, { referencia: 'B', fecha_hora: '2026-12-03 09:00' }),
      makeRow(3, { referencia: 'C', fecha_hora: '2026-02-30 09:00' }),
    ]))
    expect(errors).toEqual([
      { row: 1, field: 'fecha_hora', code: 'BAD_DATE' },
      { row: 2, field: 'fecha_hora', code: 'FUTURE_DATE' },
      { row: 3, field: 'fecha_hora', code: 'BAD_DATE' },
    ])
  })

  it.each(['#N/A', 'N/A', '0', '-', 'x'.repeat(101)])('rejects %s as codigo_guia', (value) => {
    expect(errorsOf(plan([makeRow(1, { codigo_guia: value })]))).toEqual([{ row: 1, field: 'codigo_guia', code: 'BAD_CODE' }])
  })

  it.each([['1.5', 1.5], ['1,5', 1.5], [2, 2], [' 0.001 ', 0.001], ['', null], [null, null]])('accepts peso_kg %j', (value, expected) => {
    const [group] = plan([makeRow(1, { peso_kg: value })]).groups
    expect(group.valid).toBe(true)
    expect(group.record.tarimas[0].guias[0].peso).toBe(expected)
  })

  it.each(['abc', '1.5kg', 0, -1, '0', 10000, '-2', '1e3'])('rejects peso_kg %j', (value) => {
    expect(errorsOf(plan([makeRow(1, { peso_kg: value })]))).toEqual([{ row: 1, field: 'peso_kg', code: 'BAD_WEIGHT' }])
  })

  it('reports MIXED_HEADER for rows that differ from the first one of a referencia group', () => {
    const errors = errorsOf(plan([
      makeRow(1, { referencia: 'R' }), makeRow(2, { referencia: 'R', canal: 'Tienda', operador: 'luis@x.com' }),
    ]))
    expect(errors).toEqual([
      { row: 2, field: 'canal', code: 'MIXED_HEADER' }, { row: 2, field: 'operador', code: 'MIXED_HEADER' },
    ])
  })

  it('rejects the unreferenced siblings of a row without a readable date', () => {
    const result = plan([makeRow(1), makeRow(2, { fecha_hora: 'ayer' })])
    expect(result.groups.map((g) => g.valid)).toEqual([false, false])
    expect(errorsOf(result)).toContainEqual({ row: 2, field: 'fecha_hora', code: 'BAD_DATE' })
  })
})

describe('duplicate rule (DropScan keeps its own: any tarima, no day limit)', () => {
  it('rejects later occurrences in the file, ignoring case, spaces and day', () => {
    const result = plan([
      makeRow(1, { codigo_guia: 'abc123' }),
      makeRow(2, { codigo_guia: ' ABC123 ', fecha_hora: '2026-11-20 09:00' }),
      makeRow(3, { codigo_guia: 'Abc123', referencia: 'Z' }),
    ])
    expect(errorsOf(result)).toEqual([
      { row: 2, field: 'codigo_guia', code: 'DUPLICATE_IN_FILE' },
      { row: 3, field: 'codigo_guia', code: 'DUPLICATE_IN_FILE' },
    ])
    expect(result.groups.map((g) => g.valid)).toEqual([true, false, false])
  })

  it('keeps the first occurrence valid and drops only the group that holds the repeat', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', codigo_guia: 'X1' }),
      makeRow(2, { referencia: 'B', codigo_guia: 'X1' }),
    ])
    expect(result.groups.map((g) => g.valid)).toEqual([true, false])
  })

  it('rejects codes already registered in any tarima of the tenant, whatever the day', () => {
    const result = plan([makeRow(1, { codigo_guia: 'old1', fecha_hora: '2026-01-05 09:00' })], {
      existingCodes: new Set(['OLD1']),
    })
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo_guia', code: 'ALREADY_REGISTERED' }])
  })
})

describe('splitting into tarimas', () => {
  const many = (count) => Array.from({ length: count }, (_, i) => makeRow(i + 1, {
    referencia: 'BIG', fecha_hora: `2026-12-01 ${String(Math.floor((count - i - 1) / 60) + 8).padStart(2, '0')}:${String((count - i - 1) % 60).padStart(2, '0')}`,
  }))

  it('splits 250 guias into 100, 100 and 50 in date order', () => {
    const [group] = plan(many(250)).groups
    expect(group.valid).toBe(true)
    expect(group.record.tarimas.map((t) => t.guias.length)).toEqual([100, 100, 50])
    const dates = group.record.tarimas.flatMap((t) => t.guias.map((g) => g.scannedAt))
    expect([...dates].sort()).toEqual(dates)
    expect(group.record.tarimas[0].guias[0].row).toBe(250)
  })

  it('honours a smaller configured guias_por_tarima', () => {
    const [group] = plan(many(7), { guiasPerTarima: 3 }).groups
    expect(group.record.tarimas.map((t) => t.guias.length)).toEqual([3, 3, 1])
  })

  it('summarizes records as tarimas, plus groups, rows and rejected rows', () => {
    const rows = [...many(5), makeRow(6, { empresa: 'Nope' })]
    const result = plan(rows, { guiasPerTarima: 2 })
    expect(result.summary).toEqual({ records: 3, groups: 1, rows: 5, rejectedRows: 1 })
  })
})
