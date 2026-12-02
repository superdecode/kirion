import { describe, it, expect } from 'vitest'
import { buildSurtidoImportPlan } from '../modules/wms/utils/surtidoImportPlan.js'
import { normalizeOrdersBlock } from '../modules/wms/utils/surtidoImportOrders.js'
import { normalizeExpectedBoxes } from '../modules/wms/utils/pickBoxes.js'
import { BOXES, makeOrder, makeRow } from './helpers/surtidoImportFakes.js'

const TZ = 'America/Mexico_City'

const makeCtx = (overrides = {}) => ({
  tz: TZ,
  now: new Date('2026-12-02T20:00:00Z'),
  operators: new Map([
    ['ana@x.com', { id: 5, name: 'Ana Lopez', email: 'ana@x.com' }],
    ['luis@x.com', { id: 6, name: 'Luis Paz', email: 'luis@x.com' }],
  ]),
  orders: normalizeOrdersBlock([makeOrder('ORD1'), makeOrder('ORD2')]),
  sessions: new Map(),
  tracking: new Map(),
  planUsage: { limit: null, used: 0 },
  ...overrides,
})

const plan = (rows, ctx) => buildSurtidoImportPlan(Object.freeze(rows.map((r) => Object.freeze(r))), makeCtx(ctx))
const errorsOf = (result) => result.groups.flatMap((group) => group.errors)

describe('grouping and record', () => {
  it('builds one record per order with sorted events, first operator and joined notes', () => {
    const result = plan([
      makeRow(1, { referencia: 'F', fecha_hora: '2026-12-01 11:00', operador: 'luis@x.com', notas: 'frio', ubicacion: 'P1', tarima_ref: ' T1 ' }),
      makeRow(2, { referencia: 'F', fecha_hora: '2026-12-01 10:00', notas: 'frio', cantidad: 2 }),
      makeRow(3, { referencia: 'F', fecha_hora: '2026-12-01 10:00', notas: 'fragil' }),
    ])
    expect(result.groups).toHaveLength(1)
    const [group] = result.groups
    expect(group).toMatchObject({ reference: 'F', rowNumbers: [1, 2, 3], valid: true, errors: [] })
    expect(group.record).toMatchObject({
      orderNo: 'ORD1', sessionExists: false, operatorId: 5, operatorName: 'Ana Lopez',
      startedAt: '2026-12-01T16:00:00.000Z', totalExpected: 4, notes: 'frio | fragil', unitCount: 4,
    })
    expect(group.record.events.map((e) => e.row)).toEqual([2, 3, 1])
    expect(group.record.events[2]).toEqual({
      row: 1, rawCode: '11111111/1', code: '11111111/1', canonical: '111111111', quantity: 1,
      scannedAt: '2026-12-01T17:00:00.000Z', ubicacion: 'P1', tarimaRef: 'T1',
      operatorId: 6, operatorName: 'Luis Paz', operatorEmail: 'luis@x.com',
    })
    expect(group.record.expectedBoxes).toEqual(normalizeExpectedBoxes(BOXES))
  })

  it('without referencia the group is the order, whatever the day', () => {
    const result = plan([
      makeRow(1), makeRow(2, { fecha_hora: '2026-11-30 08:00' }), makeRow(3, { orden_salida: 'ORD2' }),
    ])
    expect(result.groups.map((g) => g.rowNumbers)).toEqual([[1, 2], [3]])
    expect(result.groups.every((g) => g.reference === null && g.valid)).toBe(true)
  })

  it('rejects a referencia that spans two orders with MIXED_HEADER', () => {
    const result = plan([makeRow(1, { referencia: 'X' }), makeRow(2, { referencia: 'X', orden_salida: 'ORD2' })])
    expect(errorsOf(result)).toEqual([{ row: 2, field: 'orden_salida', code: 'MIXED_HEADER' }])
    expect(result.summary).toMatchObject({ records: 0, rejectedRows: 2 })
  })

  it('rejects the later group when two references use the same order', () => {
    const result = plan([makeRow(1, { referencia: 'A' }), makeRow(2, { referencia: 'B' })])
    expect(result.groups.map((g) => g.valid)).toEqual([true, false])
    expect(result.groups[1].errors).toEqual([{ row: 2, field: 'orden_salida', code: 'ORDER_IN_OTHER_GROUP' }])
  })

  it('does not mutate the input rows or the context', () => {
    const rows = [makeRow(1)]
    const ctx = makeCtx()
    const before = JSON.stringify([rows, [...ctx.orders]])
    buildSurtidoImportPlan(rows, ctx)
    expect(JSON.stringify([rows, [...ctx.orders]])).toBe(before)
  })
})

describe('row errors', () => {
  const one = (overrides, ctx) => errorsOf(plan([makeRow(1, overrides)], ctx))

  it.each([
    ['orden_salida'], ['codigo_caja'], ['fecha_hora'], ['operador'],
  ])('requires %s', (field) => {
    expect(one({ [field]: '  ' })).toContainEqual({ row: 1, field, code: 'REQUIRED' })
  })

  it('flags an order missing from the sheet block or without boxes', () => {
    expect(one({ orden_salida: 'ORD9' })).toEqual([{ row: 1, field: 'orden_salida', code: 'ORDER_NOT_IN_SHEET' }])
    const empty = normalizeOrdersBlock([makeOrder('ORD1', { expected_boxes: [] })])
    expect(one({}, { orders: empty })).toEqual([{ row: 1, field: 'orden_salida', code: 'ORDER_NOT_IN_SHEET' }])
  })

  it('flags unusable box codes and codes outside the order', () => {
    expect(one({ codigo_caja: '#N/A' })).toEqual([{ row: 1, field: 'codigo_caja', code: 'BAD_CODE' }])
    expect(one({ codigo_caja: '9'.repeat(101) })).toEqual([{ row: 1, field: 'codigo_caja', code: 'BAD_CODE' }])
    expect(one({ codigo_caja: '99999999/9' })).toEqual([{ row: 1, field: 'codigo_caja', code: 'BOX_NOT_IN_ORDER' }])
  })

  it('flags an alias shared by two boxes as ambiguous', () => {
    const orders = normalizeOrdersBlock([makeOrder('ORD1', {
      expected_boxes: [
        { canonical: 'AAAA1', codes: ['AAAA1', 'SHARED1'], quantity: 1 },
        { canonical: 'BBBB1', codes: ['BBBB1', 'SHARED1'], quantity: 1 },
      ],
    })])
    expect(one({ codigo_caja: 'SHARED1' }, { orders })).toEqual([{ row: 1, field: 'codigo_caja', code: 'AMBIGUOUS_BOX_CODE' }])
  })

  it.each([['0'], ['-1'], ['1.5'], ['abc'], [1000001]])('rejects cantidad %s', (cantidad) => {
    expect(one({ cantidad })).toEqual([{ row: 1, field: 'cantidad', code: 'BAD_QUANTITY' }])
  })

  it('accepts cantidad as a number and defaults to 1', () => {
    const ctx = { orders: normalizeOrdersBlock([makeOrder('ORD1')]) }
    expect(plan([makeRow(2, { cantidad: 2 })], ctx).groups[0].record.events[0].quantity).toBe(2)
    expect(plan([makeRow(1, { cantidad: '' })], ctx).groups[0].record.events[0].quantity).toBe(1)
  })

  it('flags bad, future and unknown values', () => {
    expect(one({ fecha_hora: '01/12/2026' })).toEqual([{ row: 1, field: 'fecha_hora', code: 'BAD_DATE' }])
    expect(one({ fecha_hora: '2026-12-03 10:00' })).toEqual([{ row: 1, field: 'fecha_hora', code: 'FUTURE_DATE' }])
    expect(one({ operador: 'no@x.com' })).toEqual([{ row: 1, field: 'operador', code: 'UNKNOWN_OPERATOR' }])
  })
})

describe('quantity accounting', () => {
  it('rejects the second occurrence of a one unit box', () => {
    const result = plan([makeRow(1), makeRow(2, { codigo_caja: '11111111/1' })])
    expect(errorsOf(result)).toEqual([{ row: 2, field: 'codigo_caja', code: 'DUPLICATE_IN_FILE' }])
  })

  it('rejects the second use of the same canonical box even when its quantity is two', () => {
    const result = plan([makeRow(2), makeRow(3, { codigo_caja: '11111111-2' })])
    expect(errorsOf(result)).toEqual([{ row: 3, field: 'codigo_caja', code: 'DUPLICATE_IN_FILE' }])
    expect(plan([makeRow(2, { cantidad: 2 })]).groups[0].valid).toBe(true)
  })

  it('rejects a cantidad above what is left', () => {
    expect(errorsOf(plan([makeRow(1, { cantidad: 2 })]))).toEqual([{ row: 1, field: 'codigo_caja', code: 'QUANTITY_EXCEEDED' }])
    expect(plan([makeRow(2, { cantidad: 2 })]).groups[0].valid).toBe(true)
  })
})

describe('existing session', () => {
  const session = (okCounts, extra = {}) => new Map([['ORD1', {
    id: 's1', status: 'open', totalExpected: 4, totalScanned: 1, expectedBoxes: [], okCounts: new Map(okCounts), ...extra,
  }]])

  it('rejects boxes already validated with ALREADY_VALIDATED', () => {
    const result = plan([makeRow(1)], { sessions: session([['111111111', 1]]) })
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo_caja', code: 'ALREADY_VALIDATED' }])
  })

  it('counts an old event stored under an alias code', () => {
    const orders = normalizeOrdersBlock([makeOrder('ORD1', { expected_boxes: [{ canonical: 'AAAA1', codes: ['AAAA1', 'ALIAS9'], quantity: 1 }] })])
    const result = plan([makeRow(1, { codigo_caja: 'AAAA1' })], { orders, sessions: session([['ALIAS9', 1]]) })
    expect(errorsOf(result)).toEqual([{ row: 1, field: 'codigo_caja', code: 'ALREADY_VALIDATED' }])
  })

  it('appends the missing boxes and reports whether the order will complete', () => {
    const sessions = session([['111111111', 1]], { totalScanned: 1, totalExpected: 4 })
    const [group] = plan([makeRow(2, { cantidad: 2 }), makeRow(3)], { sessions }).groups
    expect(group.valid).toBe(true)
    expect(group.record).toMatchObject({ sessionExists: true, sessionId: 's1', alreadyScanned: 1, willComplete: true, unitCount: 3 })
  })

  it('validates against the session snapshot when it has one', () => {
    const sessions = session([], { expectedBoxes: normalizeExpectedBoxes([{ canonical: 'ZZZZ1', codes: ['ZZZZ1'], quantity: 1 }]) })
    expect(errorsOf(plan([makeRow(1)], { sessions }))).toEqual([{ row: 1, field: 'codigo_caja', code: 'BOX_NOT_IN_ORDER' }])
  })

  it('rejects the whole group of a cancelled order', () => {
    const result = plan([makeRow(1), makeRow(2)], { tracking: new Map([['ORD1', 'cancelled']]) })
    expect(errorsOf(result)).toEqual([
      { row: 1, field: 'orden_salida', code: 'ORDER_CANCELLED' },
      { row: 2, field: 'orden_salida', code: 'ORDER_CANCELLED' },
    ])
  })
})

describe('plan limit', () => {
  const rows = [makeRow(1), makeRow(1, { row: 2, orden_salida: 'ORD2' })]

  it('rejects the orders that do not fit, in file order', () => {
    const result = plan(rows, { planUsage: { limit: 5, used: 4 } })
    expect(result.groups.map((g) => g.valid)).toEqual([true, false])
    expect(result.groups[1].errors).toEqual([{ row: 2, field: null, code: 'PLAN_LIMIT_REACHED' }])
  })

  it('does not count orders that already have a tracking row', () => {
    const result = plan(rows, { planUsage: { limit: 5, used: 5 }, tracking: new Map([['ORD1', 'assigned'], ['ORD2', 'pending_assignment']]) })
    expect(result.groups.every((g) => g.valid)).toBe(true)
  })

  it('has no limit by default', () => {
    expect(plan(rows).groups.every((g) => g.valid)).toBe(true)
  })
})
