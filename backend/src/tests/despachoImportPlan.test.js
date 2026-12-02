import { describe, it, expect } from 'vitest'
import { buildDespachoImportPlan } from '../modules/despacho/utils/despachoImportPlan.js'
import { parseSalida } from '../modules/despacho/utils/despachoImportRows.js'

const TZ = 'America/Mexico_City'

const makeCtx = (overrides = {}) => ({
  tz: TZ,
  now: new Date('2026-12-02T20:00:00Z'),
  operators: new Map([['ana@x.com', { id: 5, name: 'Ana Lopez' }], ['luis@x.com', { id: 6, name: 'Luis Paz' }]]),
  conductores: new Map([
    ['pedro ruiz', [{ id: 'c1', name: 'Pedro Ruiz' }]],
    ['dup', [{ id: 'c2', name: 'Dup' }, { id: 'c3', name: 'DUP' }]],
  ]),
  unidades: new Map([['abc-123', [{ id: 'u1', name: 'ABC-123' }]], ['dup-1', [{ id: 'u2', name: 'A' }, { id: 'u3', name: 'B' }]]]),
  orderConflicts: new Map(),
  existingScans: new Map(),
  planUsage: { limit: null, used: 0 },
  ...overrides,
})

const makeRow = (n, overrides = {}) => Object.freeze({
  row: n,
  referencia: '',
  tipo: 'por_orden',
  conductor: 'Pedro Ruiz',
  unidad: 'abc-123',
  fecha_salida: '2026-12-01',
  destino: '',
  orden_salida: `ORD${n}`,
  codigo_caja: `1234567${n}/1`,
  fecha_hora: '2026-12-01 10:00',
  operador: 'Ana@X.com',
  tarima_ref: '',
  ...overrides,
})

const plan = (rows, ctx) => buildDespachoImportPlan(Object.freeze(rows), makeCtx(ctx))
const errorsOf = (result) => result.groups.flatMap((group) => group.errors)

describe('grouping and record', () => {
  it('groups by referencia, sorts scans by date then row and builds the folio record', () => {
    const result = plan([
      makeRow(1, { referencia: 'F', fecha_hora: '2026-12-01 11:00', tarima_ref: ' T1 ', orden_salida: 'ORD1' }),
      makeRow(2, { referencia: 'F', fecha_hora: '2026-12-01 10:00', operador: 'luis@x.com', orden_salida: 'ORD2' }),
      makeRow(3, { referencia: 'F', fecha_hora: '2026-12-01 10:00', orden_salida: 'ORD1' }),
    ])
    expect(result.groups).toHaveLength(1)
    const [group] = result.groups
    expect(group).toMatchObject({ reference: 'F', rowNumbers: [1, 2, 3], valid: true, errors: [] })
    expect(group.record).toMatchObject({
      tipo: 'por_orden', conductorId: 'c1', conductorName: 'Pedro Ruiz', unidadId: 'u1', unidadName: 'ABC-123',
      fechaSalida: '2026-12-01T00:00:00.000Z', destino: null, operatorId: 6, operatorName: 'Luis Paz',
      validarPorTarimas: true, boxCount: 3,
    })
    expect(group.record.orders.map((o) => [o.orderNo, o.scans.map((s) => s.row)])).toEqual([['ORD2', [2]], ['ORD1', [3, 1]]])
    expect(group.record.orders[1].scans[1]).toEqual({
      row: 1, code: '12345671/1', scannedAt: '2026-12-01T17:00:00.000Z', tarimaRef: 'T1', operatorId: 5,
    })
  })

  it('without referencia groups by tipo, conductor, unidad, fecha_salida, destino and local day', () => {
    const result = plan([
      makeRow(1), makeRow(2, { orden_salida: 'ORD2' }),
      makeRow(3, { fecha_hora: '2026-12-01 22:00', orden_salida: 'ORD3' }),
      makeRow(4, { fecha_hora: '2026-12-02 08:00', orden_salida: 'ORD4' }),
      makeRow(5, { unidad: 'ABC-123 ', fecha_salida: '2026-12-02', orden_salida: 'ORD5' }),
      makeRow(6, { tipo: 'POR_DESTINO', destino: 'Norte', orden_salida: '' }),
      makeRow(7, { tipo: 'por_destino', destino: 'norte', orden_salida: '' }),
    ])
    expect(result.groups.map((g) => g.rowNumbers)).toEqual([[1, 2, 3], [4], [5], [6, 7]])
    expect(result.groups.every((g) => g.reference === null && g.valid)).toBe(true)
  })

  it('stores date-only fecha_salida at 00:00 UTC and date plus time in the importer zone', () => {
    const [date, time] = plan([
      makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'B', fecha_salida: '2026-12-01 18:30', orden_salida: 'O2' }),
    ]).groups
    expect(date.record.fechaSalida).toBe('2026-12-01T00:00:00.000Z')
    // H1: a time part never moves the day: the capture writes the bare date at 00:00 UTC.
    expect(time.record.fechaSalida).toBe('2026-12-01T00:00:00.000Z')
  })

  it.each(['Asia/Shanghai', 'America/Mexico_City', 'UTC'])(
    'fecha_salida "2026-12-01 00:00" (Excel date serial) stores 2026-12-01T00:00Z in %s', (tz) => {
      expect(parseSalida('2026-12-01 00:00', tz)?.toISOString()).toBe('2026-12-01T00:00:00.000Z')
      expect(parseSalida('2026-12-01 23:59', tz)?.toISOString()).toBe('2026-12-01T00:00:00.000Z')
      expect(parseSalida('2026-12-01', tz)?.toISOString()).toBe('2026-12-01T00:00:00.000Z')
      const [group] = plan([makeRow(1, { fecha_salida: '2026-12-01 00:00' })], { tz }).groups
      expect(group.record.fechaSalida).toBe('2026-12-01T00:00:00.000Z')
    }
  )

  it.each(['2026-02-30 00:00', '2026-13-01 10:00', '2026-12-01 25:00', '01/12/2026', '2026-12-01T00:00', ''])(
    'rejects the invalid fecha_salida %j', (value) => {
      expect(parseSalida(value, TZ)).toBeNull()
    }
  )

  it('por_destino keeps destino, bucket rows without order under orderNo null and does not require orden_salida', () => {
    const [group] = plan([
      makeRow(1, { referencia: 'D', tipo: 'por_destino', destino: 'Norte', orden_salida: 'ORD9' }),
      makeRow(2, { referencia: 'D', tipo: 'por_destino', destino: 'Norte', orden_salida: '' }),
    ]).groups
    expect(group.valid).toBe(true)
    expect(group.record.destino).toBe('Norte')
    expect(group.record.orders.map((o) => o.orderNo)).toEqual(['ORD9', null])
  })

  it('por_orden never stores destino', () => {
    const [group] = plan([makeRow(1, { destino: 'Norte' })]).groups
    expect(group.record.destino).toBeNull()
  })

  it('summarizes folios, rows and rejected rows', () => {
    const result = plan([makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'B', operador: 'no@x.com' })])
    expect(result.summary).toEqual({ records: 1, groups: 1, rows: 1, rejectedRows: 1 })
  })
})

describe('row validation', () => {
  it.each(['tipo', 'conductor', 'unidad', 'fecha_salida', 'codigo_caja', 'fecha_hora', 'operador'])('requires %s', (field) => {
    const result = plan([makeRow(1, { [field]: '  ' })])
    expect(errorsOf(result)).toContainEqual({ row: 1, field, code: 'REQUIRED' })
    expect(result.groups[0].valid).toBe(false)
  })

  it('requires orden_salida in por_orden and destino in por_destino', () => {
    const errors = errorsOf(plan([
      makeRow(1, { referencia: 'A', orden_salida: '' }),
      makeRow(2, { referencia: 'B', tipo: 'por_destino', destino: '' }),
    ]))
    expect(errors).toEqual([
      { row: 1, field: 'orden_salida', code: 'REQUIRED' },
      { row: 2, field: 'destino', code: 'REQUIRED' },
    ])
  })

  it('rejects an unknown tipo', () => {
    expect(errorsOf(plan([makeRow(1, { tipo: 'mixto' })]))).toEqual([{ row: 1, field: 'tipo', code: 'BAD_TIPO' }])
  })

  it('rejects unknown and ambiguous conductor and unidad and unknown operator', () => {
    const errors = errorsOf(plan([
      makeRow(1, { referencia: 'A', conductor: 'Nadie' }),
      makeRow(2, { referencia: 'B', conductor: 'dup' }),
      makeRow(3, { referencia: 'C', unidad: 'zzz' }),
      makeRow(4, { referencia: 'D', unidad: 'dup-1' }),
      makeRow(5, { referencia: 'E', operador: 'no@x.com' }),
    ]))
    expect(errors).toEqual([
      { row: 1, field: 'conductor', code: 'UNKNOWN_CONDUCTOR' },
      { row: 2, field: 'conductor', code: 'AMBIGUOUS_CONDUCTOR' },
      { row: 3, field: 'unidad', code: 'UNKNOWN_UNIDAD' },
      { row: 4, field: 'unidad', code: 'AMBIGUOUS_UNIDAD' },
      { row: 5, field: 'operador', code: 'UNKNOWN_OPERATOR' },
    ])
  })

  it('rejects bad, future and impossible dates', () => {
    const errors = errorsOf(plan([
      makeRow(1, { referencia: 'A', fecha_hora: '1/12/2026' }),
      makeRow(2, { referencia: 'B', fecha_hora: '2026-12-03 09:00' }),
      makeRow(3, { referencia: 'C', fecha_hora: '2026-02-30 09:00' }),
      makeRow(4, { referencia: 'D', fecha_salida: '2026-02-30' }),
      makeRow(5, { referencia: 'E', fecha_salida: '01/12/2026' }),
      makeRow(6, { referencia: 'F', fecha_salida: '2026-12-01 25:00' }),
    ]))
    expect(errors).toEqual([
      { row: 1, field: 'fecha_hora', code: 'BAD_DATE' },
      { row: 2, field: 'fecha_hora', code: 'FUTURE_DATE' },
      { row: 3, field: 'fecha_hora', code: 'BAD_DATE' },
      { row: 4, field: 'fecha_salida', code: 'BAD_DATE' },
      { row: 5, field: 'fecha_salida', code: 'BAD_DATE' },
      { row: 6, field: 'fecha_salida', code: 'BAD_DATE' },
    ])
  })

  it('allows a fecha_salida in the future (the capture does)', () => {
    expect(plan([makeRow(1, { fecha_salida: '2026-12-25' })]).groups[0].valid).toBe(true)
  })

  it.each(['#N/A', 'N/A', '0', '-', 'x'.repeat(101), '!!!'])('rejects %s as codigo_caja', (value) => {
    expect(errorsOf(plan([makeRow(1, { codigo_caja: value })]))).toEqual([{ row: 1, field: 'codigo_caja', code: 'BAD_CODE' }])
  })

  it('normalizes codes like the capture (normalizeScanCode)', () => {
    const [group] = plan([makeRow(1, { codigo_caja: ' 12345678-1 ' })]).groups
    expect(group.record.orders[0].scans[0].code).toBe('12345678-1')
    const [json] = plan([makeRow(2, { codigo_caja: '{"id":"98765432/3"}' })]).groups
    expect(json.record.orders[0].scans[0].code).toBe('98765432/3')
  })

  it('reserves the SIN-ORDEN bucket name', () => {
    expect(errorsOf(plan([makeRow(1, { orden_salida: 'sin-orden' })]))).toEqual([
      { row: 1, field: 'orden_salida', code: 'BAD_ORDER' },
    ])
  })

  it('reports MIXED_HEADER for rows that differ from the first one of a referencia group', () => {
    const errors = errorsOf(plan([
      makeRow(1, { referencia: 'R' }),
      makeRow(2, { referencia: 'R', unidad: 'dup-1', tipo: 'por_destino', destino: 'N', orden_salida: '' }),
    ]))
    expect(errors).toContainEqual({ row: 2, field: 'tipo', code: 'MIXED_HEADER' })
    expect(errors).toContainEqual({ row: 2, field: 'unidad', code: 'MIXED_HEADER' })
    expect(errors).toContainEqual({ row: 2, field: 'destino', code: 'MIXED_HEADER' })
  })

  it('rejects the unreferenced siblings of a row without a readable date', () => {
    const result = plan([makeRow(1), makeRow(2, { fecha_hora: 'ayer', orden_salida: 'O2' })])
    expect(result.groups.map((g) => g.valid)).toEqual([false, false])
  })
})

describe('duplicates (the capture scan rules, day taken from the row date)', () => {
  it('rejects later repeats of a box inside the same folio', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', codigo_caja: '11111111/1' }),
      makeRow(2, { referencia: 'A', codigo_caja: ' 11111111/1 ', orden_salida: 'ORD2', fecha_hora: '2026-11-20 09:00' }),
    ])
    expect(errorsOf(result)).toEqual([{ row: 2, field: 'codigo_caja', code: 'DUPLICATE_IN_FILE' }])
  })

  it('rejects a box repeated the same local day in another folio of the file (the later one)', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', codigo_caja: '11111111/1', orden_salida: 'O1' }),
      makeRow(2, { referencia: 'B', codigo_caja: '11111111/1', orden_salida: 'O2' }),
    ])
    expect(errorsOf(result)).toEqual([{ row: 2, field: 'codigo_caja', code: 'DUPLICATE_CROSS_FOLIO' }])
    expect(result.groups.map((g) => g.valid)).toEqual([true, false])
  })

  it('accepts the same box another local day in another folio', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', codigo_caja: '11111111/1', orden_salida: 'O1' }),
      makeRow(2, { referencia: 'B', codigo_caja: '11111111/1', orden_salida: 'O2', fecha_hora: '2026-11-30 10:00' }),
    ])
    expect(result.groups.map((g) => g.valid)).toEqual([true, true])
  })

  it('rejects the same box for the same order in another folio, any day', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', codigo_caja: '11111111/1', orden_salida: 'O1' }),
      makeRow(2, { referencia: 'B', codigo_caja: '11111111/1', orden_salida: 'O1', fecha_hora: '2026-11-30 10:00' }),
    ])
    expect(errorsOf(result)).toContainEqual({ row: 2, field: 'codigo_caja', code: 'DUPLICATE_ORDER_BOX' })
  })

  it('uses the local day of the row, not the UTC day, for the same-day rule', () => {
    const existing = new Map([['11111111/1', [{ validatedAt: '2026-12-02T04:30:00.000Z', folioNumero: 'DSP-1', orderNo: 'X' }]]])
    // 2026-12-01 22:30 local = 2026-12-02 04:30Z: same local day as the row below.
    const same = plan([makeRow(1, { codigo_caja: '11111111/1', fecha_hora: '2026-12-01 09:00' })], { existingScans: existing })
    expect(errorsOf(same)).toEqual([{ row: 1, field: 'codigo_caja', code: 'DUPLICATE_CROSS_FOLIO' }])
    const other = plan([makeRow(1, { codigo_caja: '11111111/1', fecha_hora: '2026-12-02 09:00' })], { existingScans: existing })
    expect(other.groups[0].valid).toBe(true)
  })

  it('rejects a box already validated for the same order in a non-cancelled folio, any day', () => {
    const existing = new Map([['11111111/1', [{ validatedAt: '2026-01-02T12:00:00.000Z', folioNumero: 'DSP-1', orderNo: 'ORD1' }]]])
    const result = plan([makeRow(1, { codigo_caja: '11111111/1' })], { existingScans: existing })
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo_caja', code: 'DUPLICATE_ORDER_BOX' }])
  })

  it('does not apply the same-order rule to rows without order (por_destino bucket)', () => {
    const existing = new Map([['11111111/1', [{ validatedAt: '2026-01-02T12:00:00.000Z', folioNumero: 'DSP-1', orderNo: null }]]])
    const result = plan([makeRow(1, { tipo: 'por_destino', destino: 'N', orden_salida: '', codigo_caja: '11111111/1' })], { existingScans: existing })
    expect(result.groups[0].valid).toBe(true)
  })
})

describe('orders', () => {
  it('rejects the rows of a cancelled order and of an order in another active folio', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', orden_salida: 'CAN' }),
      makeRow(2, { referencia: 'B', orden_salida: 'USED' }),
    ], { orderConflicts: new Map([['CAN', 'cancelled'], ['USED', 'folio']]) })
    expect(errorsOf(result)).toEqual([
      { row: 1, field: 'orden_salida', code: 'ORDER_CANCELLED' },
      { row: 2, field: 'orden_salida', code: 'ORDER_IN_ACTIVE_FOLIO' },
    ])
  })

  it('rejects the whole group when one of its orders conflicts', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', orden_salida: 'OK' }),
      makeRow(2, { referencia: 'A', orden_salida: 'CAN' }),
    ], { orderConflicts: new Map([['CAN', 'cancelled']]) })
    expect(result.groups[0].valid).toBe(false)
    expect(result.groups[0].record).toBeNull()
  })

  it('an order used by an earlier folio of the same file conflicts for the later folio', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', orden_salida: 'O1' }),
      makeRow(2, { referencia: 'B', orden_salida: 'O1', codigo_caja: '22222222/1' }),
    ])
    expect(errorsOf(result)).toEqual([{ row: 2, field: 'orden_salida', code: 'ORDER_IN_ACTIVE_FOLIO' }])
  })
})

describe('M6: por_destino is not stricter than the capture', () => {
  const dest = (n, overrides = {}) => makeRow(n, { tipo: 'por_destino', destino: 'Norte', ...overrides })

  it('allows an order that is already in another non-cancelled folio', () => {
    const result = plan([dest(1, { referencia: 'A', orden_salida: 'USED' })], { orderConflicts: new Map([['USED', 'folio']]) })
    expect(result.groups[0].valid).toBe(true)
  })

  it('allows splitting one order across two por_destino folios of the same file', () => {
    const result = plan([
      dest(1, { referencia: 'A', orden_salida: 'O1' }),
      dest(2, { referencia: 'B', orden_salida: 'O1', codigo_caja: '22222222/1' }),
    ])
    expect(errorsOf(result)).toEqual([])
    expect(result.summary.records).toBe(2)
  })

  it('allows a por_destino folio after a por_orden folio of the same file uses the order', () => {
    const result = plan([
      makeRow(1, { referencia: 'A', orden_salida: 'O1' }),
      dest(2, { referencia: 'B', orden_salida: 'O1', codigo_caja: '22222222/1' }),
    ])
    expect(errorsOf(result)).toEqual([])
  })

  it('still rejects a por_orden folio when an earlier por_destino folio of the file uses the order', () => {
    const result = plan([
      dest(1, { referencia: 'A', orden_salida: 'O1' }),
      makeRow(2, { referencia: 'B', orden_salida: 'O1', codigo_caja: '22222222/1' }),
    ])
    expect(errorsOf(result)).toEqual([{ row: 2, field: 'orden_salida', code: 'ORDER_IN_ACTIVE_FOLIO' }])
  })

  it('still rejects a cancelled order in por_destino', () => {
    const result = plan([dest(1, { referencia: 'A', orden_salida: 'CAN' })], { orderConflicts: new Map([['CAN', 'cancelled']]) })
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'orden_salida', code: 'ORDER_CANCELLED' }])
  })

  it('keeps the box-level rules: same box validated for that order in another folio', () => {
    const existing = new Map([['12345671/1', [{ validatedAt: '2026-11-20T16:00:00Z', orderNo: 'O1' }]]])
    const result = plan([dest(1, { referencia: 'A', orden_salida: 'O1' })], { existingScans: existing })
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo_caja', code: 'DUPLICATE_ORDER_BOX' }])
  })

  it('keeps the box-level rules: same box the same day in another folio', () => {
    const existing = new Map([['12345671/1', [{ validatedAt: '2026-12-01T16:00:00Z', orderNo: null }]]])
    const result = plan([dest(1, { referencia: 'A', orden_salida: '' })], { existingScans: existing })
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo_caja', code: 'DUPLICATE_CROSS_FOLIO' }])
  })
})

describe('plan limit', () => {
  const folios = (count) => Array.from({ length: count }, (_, i) => makeRow(i + 1, { referencia: `F${i}`, orden_salida: `O${i}` }))

  it('is not applied without a limit', () => {
    expect(plan(folios(3), { planUsage: { limit: null, used: 0 } }).summary.records).toBe(3)
  })

  it('lets new folios in while used is below the limit and rejects the excess, in file order', () => {
    const result = plan(folios(3), { planUsage: { limit: 10, used: 8 } })
    expect(result.groups.map((g) => g.valid)).toEqual([true, true, false])
    expect(result.groups[2].errors).toEqual([{ row: 3, field: null, code: 'PLAN_LIMIT_REACHED' }])
    expect(result.summary).toEqual({ records: 2, groups: 2, rows: 2, rejectedRows: 1 })
  })

  it('does not count folios that are already invalid', () => {
    const rows = [makeRow(1, { referencia: 'A', operador: 'no@x.com' }), makeRow(2, { referencia: 'B', orden_salida: 'O2' })]
    expect(plan(rows, { planUsage: { limit: 1, used: 0 } }).groups.map((g) => g.valid)).toEqual([false, true])
  })

  it('rejects everything when the month is full', () => {
    expect(plan(folios(1), { planUsage: { limit: 5, used: 5 } }).groups[0].valid).toBe(false)
  })
})

describe('immutability', () => {
  it('does not change the input rows', () => {
    const rows = Object.freeze([makeRow(1), makeRow(2, { orden_salida: 'O2' })])
    expect(() => buildDespachoImportPlan(rows, makeCtx())).not.toThrow()
  })
})

it('does not apply daylight-saving gaps to a date-only field with a valid clock', () => {
  expect(parseSalida('2026-03-08 02:30', 'America/New_York')?.toISOString()).toBe('2026-03-08T00:00:00.000Z')
})
