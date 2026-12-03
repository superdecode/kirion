import { describe, expect, it, vi } from 'vitest'
import { buildRecepcionImportPlan } from '../modules/recepcion/utils/recepcionImportPlan.js'
import { loadRecepcionImportLookups } from '../modules/recepcion/utils/recepcionImportData.js'

const tz = 'America/Mexico_City'
const date = '2026-12-01 23:30'
const row = (number, changes = {}) => ({
  row: number, codigo_caja: `BOX${number}`, fecha_hora: date,
  operador: 'operador@example.com', ubicacion: 'A-1', ...changes,
})
const order = (changes = {}) => ({
  id: 'order-1', estado: 'pendiente_validacion', mode: 'ubicacion',
  lines: new Map([['BOX2', [{ id: 'line-2', code: 'BOX2', sku: 'SKU2' }]]]), ...changes,
})
const context = (changes = {}) => ({
  tz, now: new Date('2026-12-03T12:00:00Z'),
  operators: new Map([
    ['operador@example.com', { id: 10, name: 'Operador' }],
    ['otro@example.com', { id: 20, name: 'Otro' }],
  ]),
  orders: new Map(),
  existingScans: new Map(),
  planUsage: { limit: null, used: 0 },
  ...changes,
})
const errors = (plan) => plan.groups.flatMap((group) => group.errors)

describe('buildRecepcionImportPlan', () => {
  it('exige los cuatro campos de la plantilla y valida el operador activo y la fecha', () => {
    const plan = buildRecepcionImportPlan([
      { row: 2, referencia: 'sin-campos' },
      row(3, { operador: 'inactivo@example.com', fecha_hora: '2026-12-03 07:00' }),
      row(4, { fecha_hora: '2026-11-31 09:00' }),
    ], context())
    expect(errors(plan)).toEqual([
      ...['codigo_caja', 'fecha_hora', 'operador', 'ubicacion'].map((field) => ({ row: 2, field, code: 'REQUIRED' })),
      { row: 3, field: 'fecha_hora', code: 'FUTURE_DATE' },
      { row: 3, field: 'operador', code: 'UNKNOWN_OPERATOR' },
      { row: 4, field: 'fecha_hora', code: 'BAD_DATE' },
    ])
  })

  it('agrupa por referencia o por operador y dia local y conserva los datos de cada captura', () => {
    const plan = buildRecepcionImportPlan([
      row(2, { referencia: 'R1', cliente: 'Cliente' }),
      row(3, { referencia: 'R1', operador: 'OTRO@example.com', fecha_hora: '2026-12-02 09:00' }),
      row(4),
      row(5, { operador: ' OPERADOR@example.com ' }),
      row(6, { operador: 'otro@example.com' }),
      row(7, { fecha_hora: '2026-12-02 09:00' }),
    ], context())
    expect(plan.groups.map((group) => group.rowNumbers)).toEqual([[2, 3], [4, 5], [6], [7]])
    expect(plan.groups[0]).toMatchObject({
      reference: 'R1', valid: true,
      record: { cliente: 'Cliente', createdAt: '2026-12-02T05:30:00.000Z', boxCount: 2,
        scans: [
          { row: 2, code: 'BOX2', operatorId: 10, ubicacion: 'A-1', scannedAt: '2026-12-02T05:30:00.000Z' },
          { row: 3, code: 'BOX3', operatorId: 20, ubicacion: 'A-1', scannedAt: '2026-12-02T15:00:00.000Z' },
        ],
      },
    })
    expect(plan.summary).toEqual({ records: 4, groups: 4, rows: 6, rejectedRows: 0 })
  })

  it('rechaza duplicados del mismo dia local en archivo o registrados y admite otro dia', () => {
    const plan = buildRecepcionImportPlan([
      row(2, { referencia: 'primero', codigo_caja: '123456-1' }),
      row(3, { referencia: 'duplicado', codigo_caja: '123456/1' }),
      row(4, { referencia: 'otro-dia', codigo_caja: '123456/1', fecha_hora: '2026-12-02 00:00' }),
      row(5, { referencia: 'registrado' }),
      row(6, { referencia: 'registrado' }),
      row(7, { referencia: 'dia-siguiente', codigo_caja: 'BOX5', fecha_hora: '2026-12-02 00:00' }),
    ], context({ existingScans: new Map([['BOX5', new Set(['2026-12-01'])]]) }))
    expect(errors(plan)).toEqual([
      { row: 3, field: 'codigo_caja', code: 'DUPLICATE_IN_FILE' },
      { row: 5, field: 'codigo_caja', code: 'DUPLICATE_EXISTING' },
    ])
    expect(plan.groups.map((group) => group.valid)).toEqual([true, false, true, false, true])
    expect(plan.summary.rejectedRows).toBe(3)
  })

  it('acepta folio o IB Order, valida solo pendientes y admite un rechazo parcial', () => {
    const existing = order()
    const plan = buildRecepcionImportPlan([
      row(2, { orden_existente: 'INB-001' }),
      row(3, { orden_existente: 'ib-01' }),
      row(4, { orden_existente: 'IB-01', codigo_caja: 'BOX2', fecha_hora: '2026-12-02 08:00' }),
    ], context({ orders: new Map([['inb-001', [existing]], ['ib-01', [existing]]]) }))
    expect(plan.groups[0]).toMatchObject({
      valid: true, rowNumbers: [2, 3],
      errors: [{ row: 3, field: 'codigo_caja', code: 'BOX_NOT_PENDING' }],
      record: { orderId: 'order-1', boxCount: 1, scans: [{ row: 2, lineId: 'line-2', sku: 'SKU2' }] },
    })
    expect(plan.groups[1].valid).toBe(false)
    expect(plan.summary).toEqual({ records: 1, groups: 1, rows: 1, rejectedRows: 2 })
  })

  it('rechaza identificadores inexistentes o ambiguos y ordenes canceladas o sin modo', () => {
    const plan = buildRecepcionImportPlan([
      row(2, { orden_existente: 'inexistente' }),
      row(3, { orden_existente: 'ambigua' }),
      row(4, { orden_existente: 'cancelada' }),
      row(5, { orden_existente: 'sin-modo' }),
    ], context({ orders: new Map([
      ['ambigua', [order(), order({ id: 'order-2' })]],
      ['cancelada', [order({ id: 'cancelled-order', estado: 'cancelado' })]],
      ['sin-modo', [order({ id: 'unconfigured-order', mode: null })]],
    ]) }))
    expect(errors(plan).map((error) => error.code)).toEqual([
      'UNKNOWN_ORDER', 'AMBIGUOUS_ORDER', 'ORDER_CANCELLED', 'ORDER_VALIDATION_MODE_REQUIRED',
    ])
  })

  it('limita nuevas ordenes y permite validar las existentes con la cuota agotada', () => {
    const plan = buildRecepcionImportPlan([
      row(2, { orden_existente: 'inb-001' }),
      row(3, { referencia: 'nueva-1' }),
      row(4, { referencia: 'nueva-2' }),
    ], context({
      orders: new Map([['inb-001', [order()]]]), planUsage: { limit: 5, used: 4 },
    }))
    expect(plan.groups.map((group) => group.valid)).toEqual([true, true, false])
    expect(errors(plan)).toEqual([{ row: 4, field: null, code: 'PLAN_LIMIT_REACHED' }])
    expect(plan.planLimit).toEqual({ limit: 5, used: 4, remaining: 1, requested: 2, rejected: 1 })
  })

  it('cuenta el mes local de la primera fila y admite un grupo historico con cupo agotado', () => {
    const plan = buildRecepcionImportPlan([
      row(2, { referencia: 'historica', fecha_hora: '2026-11-30 23:30' }),
      row(3, { referencia: 'historica', fecha_hora: '2026-12-01 00:05' }),
      row(4, { referencia: 'actual', fecha_hora: '2026-12-01 00:10' }),
    ], context({ now: new Date('2026-12-01T06:30:00Z'), planUsage: { limit: 1, used: 1 } }))
    expect(plan.groups.map((group) => group.valid)).toEqual([true, false])
    expect(plan.groups[0].record.createdAt).toBe('2026-12-01T05:30:00.000Z')
    expect(plan.planLimit).toEqual({ limit: 1, used: 1, remaining: 0, requested: 1, rejected: 1 })
  })

  it('admite 5000 filas y rechaza la siguiente, incluso con todas las celdas validas', () => {
    const rows = Array.from({ length: 5001 }, (_, index) => row(index + 2))
    expect(buildRecepcionImportPlan(rows.slice(0, 5000), context()).summary.rows).toBe(5000)
    expect(buildRecepcionImportPlan(rows, context()).error).toBe('TOO_MANY_ROWS')
  })

  it.each(['referencia', 'orden_existente', 'codigo_caja', 'fecha_hora', 'operador', 'ubicacion', 'cliente'])(
    'rechaza una celda de %s de mas de 255 caracteres',
    (field) => expect(buildRecepcionImportPlan([row(2, { [field]: 'x'.repeat(256) })], context()).error)
      .toBe('INVALID_ROWS'),
  )
})

describe('loadRecepcionImportLookups', () => {
  it('carga solo operadores activos, ordenes citadas, pendientes, escaneos del dia y cuota del tenant', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 10, email: 'Operador@example.com', nombre_completo: 'Operador' }] })
      .mockResolvedValueOnce({ rows: [{
        id: 'order-1', folio: 'INB-001', inbound_order_no: 'IB-01',
        estado: 'pendiente_validacion', mode: 'ubicacion',
      }] })
      .mockResolvedValueOnce({ rows: [{
        id: 'line-2', order_id: 'order-1', custom_box_barcode: 'BOX2', sku: 'SKU2', normalized_code: 'BOX2',
      }] })
      .mockResolvedValueOnce({ rows: [{ code: 'BOX2', day: '2026-12-01' }] })
      .mockResolvedValueOnce({ rows: [{ lim: 5 }] })
      .mockResolvedValueOnce({ rows: [{ count: '4' }] })
    const lookups = await loadRecepcionImportLookups(query, 'tenant', [
      row(2, { orden_existente: 'INB-001' }),
      row(3, { orden_existente: 'ib-01', codigo_caja: 'BOX2' }),
    ], tz, new Date('2026-12-01T05:45:00Z'))
    expect(lookups).toEqual({
      operators: new Map([['operador@example.com', { id: 10, name: 'Operador' }]]),
      orders: new Map([['inb-001', [order()]], ['ib-01', [order()]]]),
      existingScans: new Map([['BOX2', new Set(['2026-12-01'])]]),
      planUsage: { limit: 5, used: 4 },
    })
    expect(query.mock.calls.every(([, params]) => params[0] === 'tenant')).toBe(true)
    expect(query.mock.calls[0]).toEqual([expect.stringContaining("estado = 'ACTIVO'"), ['tenant', ['operador@example.com']]])
    expect(query.mock.calls[1][1]).toEqual(['tenant', ['inb-001', 'ib-01']])
    expect(query.mock.calls[2]).toEqual([expect.stringContaining("estado_validacion = 'pendiente'"), ['tenant', ['order-1'], ['BOX2']]])
    expect(query.mock.calls[3]).toEqual([expect.stringContaining("resultado = 'correcto'"), ['tenant', ['BOX2'], ['2026-12-01'], tz]])
    expect(query.mock.calls[5]).toEqual([
      expect.stringMatching(/created_at >=[\s\S]+created_at </),
      ['tenant', '2026-11-01', tz],
    ])
  })
})
