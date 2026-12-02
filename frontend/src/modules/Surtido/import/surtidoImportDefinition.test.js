import { describe, expect, it, vi } from 'vitest'
import es from '../../../core/stores/locales/es'
import zh from '../../../core/stores/locales/zh'
import { hasPendingSync, makeImportPayload } from '../../../core/import/importFlow'
import { buildSurtidoOrders, surtidoImportDefinition as definition } from './surtidoImportDefinition'

vi.mock('../../../core/services/api', () => ({ default: {} }))

const rows = Object.freeze([{ orden_salida: ' A ' }, { orden_salida: 'B' }, { orden_salida: 'A' }, { orden_salida: '' }])
const found = { success: true, partial: false, data: {
  outboundOrderNo: 'A', receiverName: 'Destino', packageList: [{ customizeCode: '12345678-1', boxType: 'BX-12', quantity: 2 }],
} }

describe('Surtido import definition', () => {
  it('sends one complete snapshot per exact order and omits orders missing from the sheet', async () => {
    const lookup = vi.fn(async (order) => order === 'A' ? found : { success: true, partial: false, data: null })
    expect(await buildSurtidoOrders(rows, lookup)).toEqual([{
      outbound_order_no: 'A', third_order_no: null, receiver_name: 'Destino', logistics_track_no: null,
      logistics_channel: null, outbound_delivery_at: null, total_expected: 2,
      expected_boxes: [{ canonical: '12345678-1', codes: ['12345678-1', 'BX-12'], quantity: 2 }],
    }])
    expect(lookup.mock.calls).toEqual([['A'], ['B']])
  })

  it('does not treat another order reached through an alias as the requested order', async () => {
    expect(await buildSurtidoOrders([{ orden_salida: 'ALIAS' }], async () => found)).toEqual([])
  })

  it.each([{ ...found, partial: true }, { success: false }, null])('fails closed for %j', async (response) => {
    await expect(buildSurtidoOrders(rows, async () => response)).rejects.toMatchObject({ code: 'OUTBOUND_UNAVAILABLE' })
  })

  it('includes the snapshot in the same measured payload used for review and commit', async () => {
    const orders = [{ outbound_order_no: 'A' }]
    const payload = await makeImportPayload({ buildExtra: async () => ({ orders }) }, rows, 'surtido.xlsx')
    expect(payload).toEqual({ rows, file_name: 'surtido.xlsx', orders })
  })

  it('blocks unsynced local captures, but ignores a different owner', () => {
    const owner = { userId: 2, tenantId: 'a' }
    const foreign = { userId: 3, tenantId: 'a' }
    const queues = { moduleQueue: [{ type: 'lote_commit', owner: foreign }] }
    expect(hasPendingSync(queues, definition, owner, [{ kind: 'event', owner: foreign }])).toBe(false)
    expect(hasPendingSync(queues, definition, owner, [{ kind: 'event', owner }])).toBe(true)
    expect(hasPendingSync({ moduleQueue: [{ type: 'surtido_event' }] }, definition, owner)).toBe(true)
  })

  it('has localized keys and cell limits for the entire template', () => {
    expect(Object.fromEntries(definition.columns.map(({ key, maxLength }) => [key, maxLength]))).toEqual({
      referencia: 255, orden_salida: 255, codigo_caja: 255, fecha_hora: 255, operador: 255,
      cantidad: 255, ubicacion: 255, notas: 1000, tarima_ref: 255,
    })
    for (const key of [
      ...definition.instructionKeys, ...definition.columns.map((col) => col.helpKey),
      ...definition.previewColumns.map((col) => col.labelKey), ...Object.values(definition.errorKeys),
    ]) {
      expect(es[key], key).toBeTruthy()
      expect(zh[key], key).toMatch(/[\u3400-\u9fff]/)
    }
  })
})

it('omits an order whose sheet snapshot cannot identify all its boxes', async () => {
  const incomplete = { ...found, data: { ...found.data, packageList: [...found.data.packageList, { quantity: 1 }] } }
  expect(await buildSurtidoOrders([{ orden_salida: 'A' }], async () => incomplete)).toEqual([])
})
