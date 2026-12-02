import { EXAMPLE_REFERENCE } from '../../../core/import/parseSheet'
import { fill } from '../../../core/import/importFlow'
import { DESPACHO_CELL_LIMITS } from './despachoImportLimits'
import { commitDespachoImport, previewDespachoImport } from '../services/despachoService'

const column = (key, required, example) => ({
  key, required, example, helpKey: `import.despacho.help.${key}`,
  ...(DESPACHO_CELL_LIMITS[key] ? { maxLength: DESPACHO_CELL_LIMITS[key] } : {}),
})

const COLUMNS = [
  column('referencia', false, EXAMPLE_REFERENCE),
  column('tipo', true, 'por_orden'),
  column('conductor', true, 'Juan Perez'),
  column('unidad', true, 'ABC-123'),
  column('fecha_salida', true, '2026-12-01'),
  column('destino', false, ''),
  column('orden_salida', false, 'OBC-0001'),
  column('codigo_caja', true, 'CAJA-000123'),
  column('fecha_hora', true, '2026-12-01 09:30'),
  column('operador', true, 'operador@empresa.com'),
  column('tarima_ref', false, ''),
]

const countText = (value) => (value === null || value === undefined ? '' : String(value))

function reviewNotes(preview, t) {
  const { planLimit } = preview
  if (planLimit?.limit === null || planLimit?.limit === undefined) return []
  const usage = fill(t('import.despacho.note.plan'), { used: planLimit.used, limit: planLimit.limit })
  if (planLimit.used >= planLimit.limit) return [usage, t('import.despacho.note.planReached')]
  const values = { remaining: planLimit.remaining, rejected: planLimit.rejected }
  if (planLimit.rejected > 0) return [usage, fill(t('import.despacho.note.planExceeds'), values)]
  // Imports count toward the monthly limit: warn when this one takes all that is left.
  const takesAll = planLimit.remaining > 0 && planLimit.requested >= planLimit.remaining
  return takesAll ? [usage, fill(t('import.despacho.note.planUses'), values)] : [usage]
}

// Codigos del servidor con texto propio: los comunes no mencionan folios ni ordenes.
const ERROR_CODES = [
  'REQUIRED', 'BAD_DATE', 'BAD_TIPO', 'UNKNOWN_CONDUCTOR', 'AMBIGUOUS_CONDUCTOR', 'UNKNOWN_UNIDAD',
  'AMBIGUOUS_UNIDAD', 'BAD_CODE', 'DUPLICATE_IN_FILE', 'DUPLICATE_CROSS_FOLIO', 'DUPLICATE_ORDER_BOX',
  'BAD_ORDER', 'ORDER_CANCELLED', 'ORDER_IN_ACTIVE_FOLIO', 'MIXED_HEADER', 'PLAN_LIMIT_REACHED', 'TOO_LONG',
]

export const despachoImportDefinition = {
  id: 'despacho',
  templateName: 'plantilla-importacion-despacho.xlsx',
  columns: COLUMNS,
  instructionKeys: ['tipo', 'catalogos', 'destino', 'fechas', 'operador', 'grupos', 'cajas', 'cerrados', 'deshacer', 'limite', 'inactivos', 'medianoche', 'numeros', 'completos', 'reportes']
    .map((name) => `import.despacho.rule.${name}`),
  previewColumns: [
    { key: 'tipo', labelKey: 'import.despacho.col.tipo' },
    { key: 'conductor', labelKey: 'import.despacho.col.conductor' },
    { key: 'unidad', labelKey: 'import.despacho.col.unidad' },
    { key: 'fecha_salida', labelKey: 'import.despacho.col.fecha_salida' },
    { key: 'ordenes', labelKey: 'import.despacho.col.ordenes', getValue: (group) => countText(group.record?.orderCount) },
    { key: 'cajas', labelKey: 'import.despacho.col.cajas', getValue: (group) => countText(group.record?.boxCount) },
  ],
  errorKeys: Object.fromEntries(ERROR_CODES.map((code) => [code, `import.despacho.error.${code}`])),
  reviewNotes,
  getRecordCode: (record) => record.folio_numero,
  recordsScreenKey: 'import.despacho.screen',
  // Folios created offline and queued scans must reach the server before importing.
  pendingQueueTypes: ['despacho_create_folio', 'despacho_order_scan', 'despacho_folio_scan'],
  preview: previewDespachoImport,
  commit: commitDespachoImport,
}
