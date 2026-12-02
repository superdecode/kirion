import { EXAMPLE_REFERENCE } from '../../../core/import/parseSheet'
import { fill } from '../../../core/import/importFlow'
import { createOutboundImportLookup } from '../../WmsHub/services/googleSheetsService'
import { commitSurtidoImport, previewSurtidoImport } from '../services/surtidoService'
import { useSurtidoStore } from '../stores/surtidoStore'

const column = (key, required, example) => ({
  key, required, example, helpKey: `import.surtido.help.${key}`, maxLength: key === 'notas' ? 1000 : 255,
})

const COLUMNS = [
  column('referencia', false, EXAMPLE_REFERENCE),
  column('orden_salida', true, 'OBC-0001'),
  column('codigo_caja', true, '12345678-1'),
  column('fecha_hora', true, '2026-12-01 09:30'),
  column('operador', true, 'operador@empresa.com'),
  column('cantidad', false, 1),
  column('ubicacion', false, ''),
  column('notas', false, ''),
  column('tarima_ref', false, ''),
]

const unavailable = () => Object.assign(new Error('OUTBOUND_UNAVAILABLE'), { code: 'OUTBOUND_UNAVAILABLE' })
const text = (value) => String(value ?? '').trim()
const optional = (value) => text(value) || null

function snapshot(detail, orderNo) {
  const expectedBoxes = detail.packageList.flatMap((box) => {
    const codes = [...new Set([box.customizeCode, box.boxCode, box.boxType].map(text).filter(Boolean))]
    const quantity = Number(box.quantity ?? box.totalPackageQty ?? box.qty ?? 1)
    if (!Number.isInteger(quantity) || quantity < 1) throw unavailable()
    return codes.length ? [{ canonical: codes[0], codes, quantity }] : []
  })
  if (!expectedBoxes.length || expectedBoxes.length !== detail.packageList.length) return null
  return {
    outbound_order_no: orderNo,
    third_order_no: optional(detail.thirdOrderNo),
    receiver_name: optional(detail.receiverName),
    logistics_track_no: optional(detail.logisticsTrackNo),
    logistics_channel: optional(detail.logisticsChannel),
    outbound_delivery_at: optional(detail.expectedTime || detail.outboundTime),
    total_expected: expectedBoxes.reduce((sum, box) => sum + box.quantity, 0),
    expected_boxes: expectedBoxes,
  }
}

export async function buildSurtidoOrders(rows, lookup) {
  const orderNos = [...new Set(rows.map((row) => text(row.orden_salida)).filter(Boolean))]
  if (!orderNos.length) return []
  try {
    const read = lookup ?? await createOutboundImportLookup()
    const orders = []
    for (const orderNo of orderNos) {
      const result = await read(orderNo)
      if (result?.success !== true || result.partial !== false) throw unavailable()
      if (text(result.data?.outboundOrderNo) !== orderNo) continue
      const order = snapshot(result.data, orderNo)
      if (order) orders.push(order)
    }
    return orders
  } catch {
    throw unavailable()
  }
}

function reviewNotes({ planLimit }, t) {
  if (planLimit?.limit == null) return []
  const usage = fill(t('import.surtido.note.plan'), planLimit)
  if (planLimit.rejected > 0) return [usage, fill(t('import.surtido.note.planExceeds'), planLimit)]
  if (planLimit.requested > 0 && planLimit.requested === planLimit.remaining) return [usage, t('import.surtido.note.planUses')]
  return [usage]
}

const codes = [
  'OUTBOUND_UNAVAILABLE', 'INVALID_ORDERS', 'ORDER_NOT_IN_SHEET', 'ORDER_CANCELLED', 'ORDER_IN_OTHER_GROUP',
  'BOX_NOT_IN_ORDER', 'AMBIGUOUS_BOX_CODE', 'BAD_QUANTITY', 'QUANTITY_EXCEEDED', 'ALREADY_VALIDATED',
  'DUPLICATE_IN_FILE', 'MIXED_HEADER', 'PLAN_LIMIT_REACHED', 'TOO_LONG',
]

export const surtidoImportDefinition = {
  id: 'surtido',
  templateName: 'plantilla-importacion-surtido.xlsx',
  columns: COLUMNS,
  instructionKeys: ['orden', 'hoja', 'fechas', 'cajas', 'limite', 'resultado'].map((key) => `import.surtido.rule.${key}`),
  previewColumns: [
    { key: 'orden_salida', labelKey: 'import.surtido.col.orden_salida' },
    { key: 'operador', labelKey: 'import.surtido.col.operador', getValue: (group, row) => group.record?.operatorName ?? row?.operador },
    { key: 'cajas', labelKey: 'import.surtido.col.cajas', getValue: (group) => group.record && String(group.record.unitCount) },
  ],
  errorKeys: Object.fromEntries(codes.map((code) => [code, `import.surtido.error.${code}`])),
  reviewNotes,
  getRecordCode: (record) => record.outbound_order_no,
  pendingQueueTypes: ['surtido_event', 'lote_commit'],
  getPendingQueue: () => useSurtidoStore.getState().pendingSync,
  buildExtra: async (rows) => ({ orders: await buildSurtidoOrders(rows) }),
  preview: previewSurtidoImport,
  commit: commitSurtidoImport,
}
