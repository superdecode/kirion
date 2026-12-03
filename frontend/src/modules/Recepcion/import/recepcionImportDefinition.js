import { fill } from '../../../core/import/importFlow'
import { EXAMPLE_REFERENCE } from '../../../core/import/parseSheet'
import { commitRecepcionImport, previewRecepcionImport } from '../services/recepcionService'

const column = (key, required, example) => ({
  key, required, example, helpKey: `import.recepcion.help.${key}`, maxLength: 255,
})

const columns = [
  column('referencia', false, EXAMPLE_REFERENCE),
  column('orden_existente', false, ''),
  column('codigo_caja', true, '12345678-1'),
  column('fecha_hora', true, '2026-12-01 09:30'),
  column('operador', true, 'operador@empresa.com'),
  column('ubicacion', true, 'A-01'),
  column('cliente', false, ''),
]

const errorCodes = [
  'UNKNOWN_ORDER', 'AMBIGUOUS_ORDER', 'ORDER_CANCELLED', 'ORDER_VALIDATION_MODE_REQUIRED',
  'BOX_NOT_PENDING', 'DUPLICATE_EXISTING', 'PLAN_LIMIT_REACHED', 'TOO_LONG',
]

function reviewNotes({ planLimit }, t) {
  if (planLimit?.limit == null) return []
  const usage = fill(t('import.recepcion.note.plan'), planLimit)
  if (planLimit.rejected > 0) return [usage, fill(t('import.recepcion.note.planExceeds'), planLimit)]
  if (planLimit.requested > 0 && planLimit.requested === planLimit.remaining) {
    return [usage, t('import.recepcion.note.planUses')]
  }
  return [usage]
}

export const recepcionImportDefinition = {
  id: 'recepcion',
  templateName: 'plantilla-importacion-recepcion.xlsx',
  columns,
  instructionKeys: ['grupos', 'orden', 'fechas', 'operador', 'cajas', 'limite', 'permiso']
    .map((key) => `import.recepcion.rule.${key}`),
  previewColumns: [
    { key: 'orden_existente', labelKey: 'import.recepcion.col.orden_existente' },
    { key: 'operador', labelKey: 'import.recepcion.col.operador' },
    { key: 'fecha_hora', labelKey: 'import.recepcion.col.fecha_hora' },
    {
      key: 'cajas', labelKey: 'import.recepcion.col.cajas',
      getValue: (group) => group.record ? String(group.record.boxCount) : undefined,
    },
  ],
  errorKeys: Object.fromEntries(errorCodes.map((code) => [code, `import.recepcion.error.${code}`])),
  recordsScreenKey: 'import.recepcion.screen',
  getRecordCode: (record) => record.folio,
  reviewNotes,
  pendingQueueTypes: ['recepcion_scan', 'recepcion_relocate_ubicacion'],
  preview: previewRecepcionImport,
  commit: commitRecepcionImport,
}
