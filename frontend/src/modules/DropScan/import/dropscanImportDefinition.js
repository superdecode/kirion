import { EXAMPLE_REFERENCE } from '../../../core/import/parseSheet'
import { fill } from '../../../core/import/importFlow'
import { DROPSCAN_CELL_LIMITS } from './dropscanImportLimits'
import { commitDropscanImport, previewDropscanImport } from '../services/dropscanService'

const column = (key, required, example) => ({
  key, required, example, helpKey: `import.dropscan.help.${key}`,
  ...(DROPSCAN_CELL_LIMITS[key] ? { maxLength: DROPSCAN_CELL_LIMITS[key] } : {}),
})

const COLUMNS = [
  column('referencia', false, EXAMPLE_REFERENCE),
  column('empresa', true, 'Mi empresa'),
  column('canal', true, 'Mi canal'),
  column('fecha_hora', true, '2026-12-01 09:30'),
  column('operador', true, 'operador@empresa.com'),
  column('codigo_guia', true, 'GUIA-000123'),
  column('peso_kg', false, '1.5'),
]

const MAX_SPLIT_PARTS = 5

/** Como se reparte un grupo: "3 (100 + 100 + 30)". Vacio si el grupo no es valido. */
export function tarimaSplitText(record) {
  if (!record?.tarimas?.length) return ''
  const shown = record.tarimas.slice(0, MAX_SPLIT_PARTS).map(({ guideCount }) => guideCount)
  const parts = record.tarimas.length > MAX_SPLIT_PARTS ? [...shown, '...'] : shown
  return `${record.tarimaCount} (${parts.join(' + ')})`
}

function reviewNotes(preview, t) {
  const { guiasPerTarima, planLimit } = preview
  const split = guiasPerTarima ? [fill(t('import.dropscan.note.split'), { size: guiasPerTarima })] : []
  if (planLimit?.limit === null || planLimit?.limit === undefined) return split
  const usage = fill(t('import.dropscan.note.plan'), { used: planLimit.used, limit: planLimit.limit })
  const reached = planLimit.used >= planLimit.limit ? [t('import.dropscan.note.planReached')] : []
  return [...split, usage, ...reached]
}

// Codigos del servidor con texto propio: los comunes dicen "el mismo dia" (Inventario).
const ERROR_CODES = [
  'UNKNOWN_EMPRESA', 'AMBIGUOUS_EMPRESA', 'UNKNOWN_CANAL', 'AMBIGUOUS_CANAL', 'BAD_WEIGHT',
  'BAD_CODE', 'DUPLICATE_IN_FILE', 'ALREADY_REGISTERED', 'MIXED_HEADER', 'PLAN_LIMIT_REACHED', 'TOO_LONG',
]

export const dropscanImportDefinition = {
  id: 'dropscan',
  templateName: 'plantilla-importacion-dropscan.xlsx',
  columns: COLUMNS,
  instructionKeys: ['operador', 'fecha', 'grupos', 'guia', 'configuracion', 'tarimas']
    .map((name) => `import.dropscan.rule.${name}`),
  previewColumns: [
    { key: 'empresa', labelKey: 'import.dropscan.col.empresa' },
    { key: 'canal', labelKey: 'import.dropscan.col.canal' },
    { key: 'operador', labelKey: 'import.dropscan.col.operador' },
    { key: 'tarimas', labelKey: 'import.dropscan.col.tarimas', getValue: (group) => tarimaSplitText(group.record) },
  ],
  errorKeys: Object.fromEntries(ERROR_CODES.map((code) => [code, `import.dropscan.error.${code}`])),
  reviewNotes,
  getRecordCode: (record) => record.tarima_code,
  recordsScreenKey: 'import.screen.tarimas',
  // Captures queued offline on this device (scan queue by kind, module queue by type)
  // must reach the server before importing.
  pendingQueueKinds: ['create_session', 'scan'],
  pendingQueueTypes: ['dropscan_peso_update'],
  preview: previewDropscanImport,
  commit: commitDropscanImport,
}
