import { describe, expect, it, vi } from 'vitest'
import api from '../../../core/services/api.js'
import { buildTemplateWorkbook } from '../../../core/import/buildTemplate'
import { hasPendingSync, previewCellValue, reviewNotesFor } from '../../../core/import/importFlow'
import { rowsFromWorkbook } from '../../../core/import/parseSheet'
import es from '../../../core/stores/locales/es'
import { RECEPCION_CELL_LIMITS } from '../../../../../backend/src/modules/recepcion/utils/recepcionImportRows.js'
import { recepcionImportDefinition as definition } from './recepcionImportDefinition'

vi.mock('../../../core/services/api.js', () => ({ default: { post: vi.fn() } }))

const t = (key) => es[key]

describe('plantilla de Recepción', () => {
  it('marca los campos obligatorios e ignora la fila de ejemplo', () => {
    const workbook = buildTemplateWorkbook(definition, t)
    const { Datos: sheet } = workbook.Sheets
    expect(['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1'].map((cell) => sheet[cell].v)).toEqual([
      'referencia', 'orden_existente', 'codigo_caja*', 'fecha_hora*', 'operador*', 'ubicacion*', 'cliente',
    ])
    expect(sheet.A2.v).toBe('EJEMPLO')
    expect(rowsFromWorkbook(workbook, definition.columns)).toEqual({ rows: [], errors: [], missingColumns: [] })
  })

  it('aplica los mismos límites por columna que el servidor', () => {
    expect(Object.fromEntries(definition.columns.map(({ key, maxLength }) => [key, maxLength])))
      .toEqual(RECEPCION_CELL_LIMITS)
  })
})

describe('resultados y vista previa', () => {
  it('muestra las cajas aceptadas y usa el folio devuelto por el servidor', () => {
    const boxes = definition.previewColumns.find(({ key }) => key === 'cajas')
    expect(previewCellValue(boxes, { record: { boxCount: 2 } })).toBe('2')
    expect(previewCellValue(boxes, { record: null })).toBe('-')
    expect(definition.getRecordCode({ folio: 'INB-20261201-0001' })).toBe('INB-20261201-0001')
  })

  it('muestra cuánto cupo queda y cuántas órdenes nuevas se rechazarán', () => {
    const notes = reviewNotesFor(definition, {
      planLimit: { limit: 50, used: 48, remaining: 2, requested: 5, rejected: 3 },
    }, t)
    expect(notes).toEqual([
      'Cupo mensual de Recepción. Se han usado 48 de 50 órdenes.',
      'Quedan 2 órdenes en el cupo. Se rechazarán 3 órdenes nuevas del mes actual.',
    ])
  })

  it('advierte si la importación agota el cupo y omite el aviso si no consume cupo', () => {
    const notes = (planLimit) => reviewNotesFor(definition, { planLimit }, t)
    expect(notes({ limit: null, used: 50 })).toEqual([])
    expect(notes({ limit: 50, used: 50, remaining: 0, requested: 0, rejected: 0 })).toHaveLength(1)
    expect(notes({ limit: 50, used: 48, remaining: 2, requested: 2, rejected: 0 }))
      .toContain(t('import.recepcion.note.planUses'))
  })
})

describe('capturas pendientes', () => {
  const owner = { tenantId: 'tenant', userId: 1 }
  const pending = (item) => hasPendingSync({ moduleQueue: [item] }, definition, owner)

  it.each(['recepcion_scan', 'recepcion_relocate_ubicacion'])('bloquea %s del usuario actual y de la cola sin propietario', (type) => {
    expect(pending({ type, owner })).toBe(true)
    expect(pending({ type })).toBe(true)
  })

  it('ignora capturas de otro usuario, otro tenant y otros módulos', () => {
    expect(pending({ type: 'recepcion_scan', owner: { ...owner, userId: 2 } })).toBe(false)
    expect(pending({ type: 'recepcion_relocate_ubicacion', owner: { ...owner, tenantId: 'other' } })).toBe(false)
    expect(pending({ type: 'inventario_session', owner })).toBe(false)
    expect(hasPendingSync({ queue: [{ kind: 'scan', owner }] }, definition, owner)).toBe(false)
  })
})

describe('servicios de importación', () => {
  it.each(['preview', 'commit'])('envía %s con plazo de 120 segundos y devuelve los datos', async (action) => {
    const payload = { rows: [{ row: 3 }], file_name: 'recepciones.xlsx' }
    const data = { action }
    api.post.mockResolvedValueOnce({ data: { success: true, data } })
    await expect(definition[action](payload)).resolves.toBe(data)
    expect(api.post).toHaveBeenLastCalledWith(`/recepcion/orders/import/${action}`, payload, { timeout: 120000 })
  })
})
