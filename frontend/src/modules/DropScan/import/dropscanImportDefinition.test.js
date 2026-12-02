import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

import es from '../../../core/stores/locales/es.js'
import zh from '../../../core/stores/locales/zh.js'
import { errorText, hasPendingSync, checkBeforeRetryText, previewCellValue, reviewNotesFor } from '../../../core/import/importFlow'
import { buildTemplateWorkbook } from '../../../core/import/buildTemplate'
import { dropscanImportDefinition as definition, tarimaSplitText } from './dropscanImportDefinition'
import { DROPSCAN_CELL_LIMITS } from './dropscanImportLimits'
import * as XLSX from 'xlsx'

const tEs = (key) => es[key] || `MISSING:${key}`

// Every code the backend can answer (row, commit and request level).
const BACKEND_ROW_CODES = [
  'REQUIRED', 'UNKNOWN_EMPRESA', 'AMBIGUOUS_EMPRESA', 'UNKNOWN_CANAL', 'AMBIGUOUS_CANAL', 'BAD_DATE',
  'FUTURE_DATE', 'UNKNOWN_OPERATOR', 'BAD_CODE', 'DUPLICATE_IN_FILE', 'ALREADY_REGISTERED', 'BAD_WEIGHT',
  'MIXED_HEADER', 'IMPORT_FAILED', 'NOT_PROCESSED', 'PLAN_LIMIT_REACHED', 'GROUP_REJECTED',
]
const BACKEND_REQUEST_CODES = ['NO_ROWS', 'TOO_MANY_ROWS', 'INVALID_ROWS', 'IMPORT_FAILED']

describe('shape', () => {
  it('declares the template columns in order with their required flags', () => {
    expect(definition.id).toBe('dropscan')
    expect(definition.templateName).toMatch(/\.xlsx$/)
    expect(definition.columns.map((c) => `${c.key}${c.required ? '*' : ''}`)).toEqual([
      'referencia', 'empresa*', 'canal*', 'fecha_hora*', 'operador*', 'codigo_guia*', 'peso_kg',
    ])
    expect(definition.columns[0].example).toBe('EJEMPLO')
  })

  it('applies the shared cell limits to every column', () => {
    for (const { key, maxLength } of definition.columns) expect(maxLength).toBe(DROPSCAN_CELL_LIMITS[key])
  })

  it('identifies created records by tarima_code', () => {
    expect(definition.getRecordCode({ reference: 'R', tarima_code: 'TAR-20261201-001', rows: 3 }))
      .toBe('TAR-20261201-001')
  })

  it('blocks on unsynced DropScan captures of this device', () => {
    expect(definition.pendingQueueKinds).toEqual(['create_session', 'scan'])
    expect(definition.pendingQueueTypes).toEqual(['dropscan_peso_update'])
  })

  it('sends rows as they are (no stock lookup)', () => {
    expect(definition.prepareRows).toBeUndefined()
  })
})

describe('texts', () => {
  it('has Spanish and Chinese text for every help, rule and template key', () => {
    const keys = [
      ...definition.columns.map((c) => c.helpKey), ...definition.instructionKeys,
      ...definition.previewColumns.map((c) => c.labelKey),
    ]
    for (const key of keys) {
      expect(es[key], `es ${key}`).toBeTruthy()
      expect(zh[key], `zh ${key}`).toBeTruthy()
    }
  })

  it('explains every rule the spec asks for in the instructions sheet', () => {
    const book = buildTemplateWorkbook(definition, tEs)
    const text = XLSX.utils.sheet_to_csv(book.Sheets.Instrucciones)
    expect(text).not.toContain('MISSING:')
    expect(text).toMatch(/correo/)
    expect(text).toMatch(/AAAA-MM-DD HH:MM/)
    expect(text).toMatch(/referencia/)
    expect(text).toMatch(/operador, día|empresa, canal/)
    expect(text).toMatch(/ya (está|esta) registrada/)
    expect(text).toMatch(/configuraci/)
    expect(text).toMatch(/guías por tarima/)
  })

  it('builds the data sheet with the headers in order', () => {
    const book = buildTemplateWorkbook(definition, tEs)
    const [header] = XLSX.utils.sheet_to_json(book.Sheets.Datos, { header: 1 })
    expect(header).toEqual(['referencia', 'empresa*', 'canal*', 'fecha_hora*', 'operador*', 'codigo_guia*', 'peso_kg'])
  })
})

describe('error texts', () => {
  it.each([...new Set([...BACKEND_ROW_CODES, ...BACKEND_REQUEST_CODES])])('%s resolves to a known text in es and zh', (code) => {
    for (const [name, dict] of [['es', es], ['zh', zh]]) {
      const t = (key) => dict[key] || `MISSING:${key}`
      const text = errorText(t, code, definition.errorKeys)
      expect(text, `${name} ${code}`).not.toContain('MISSING:')
      expect(text, `${name} ${code}`).not.toBe(t('import.error.UNKNOWN'))
    }
  })

  it('does not reuse the same-day wording of Inventario for duplicates', () => {
    expect(errorText(tEs, 'DUPLICATE_IN_FILE', definition.errorKeys)).not.toMatch(/mismo día/)
    expect(errorText(tEs, 'ALREADY_REGISTERED', definition.errorKeys)).not.toMatch(/ese día/)
  })
})

describe('tarimaSplitText', () => {
  it('shows one tarima', () => {
    expect(tarimaSplitText({ tarimaCount: 1, tarimas: [{ guideCount: 40 }] })).toBe('1 (40)')
  })

  it('shows how a group splits', () => {
    expect(tarimaSplitText({ tarimaCount: 3, tarimas: [{ guideCount: 100 }, { guideCount: 100 }, { guideCount: 30 }] }))
      .toBe('3 (100 + 100 + 30)')
  })

  it('abbreviates a very long split', () => {
    const tarimas = Array.from({ length: 12 }, () => ({ guideCount: 100 }))
    expect(tarimaSplitText({ tarimaCount: 12, tarimas })).toBe('12 (100 + 100 + 100 + 100 + 100 + ...)')
  })

  it('is empty without a valid record', () => {
    expect(tarimaSplitText(null)).toBe('')
  })
})

describe('preview columns', () => {
  const group = { record: { tarimaCount: 2, tarimas: [{ guideCount: 100 }, { guideCount: 5 }] } }
  const first = { empresa: 'Acme', canal: 'Web', operador: 'a@b.com' }
  const byKey = Object.fromEntries(definition.previewColumns.map((c) => [c.key, c]))

  it('reads header data from the first row and the split from the group', () => {
    expect(previewCellValue(byKey.empresa, group, first)).toBe('Acme')
    expect(previewCellValue(byKey.canal, group, first)).toBe('Web')
    expect(previewCellValue(byKey.operador, group, first)).toBe('a@b.com')
    expect(previewCellValue(byKey.tarimas, group, first)).toBe('2 (100 + 5)')
  })

  it('falls back to a dash', () => {
    expect(previewCellValue(byKey.empresa, group, undefined)).toBe('-')
    expect(previewCellValue(byKey.tarimas, { record: null }, first)).toBe('-')
  })
})

describe('review notes', () => {
  const preview = (extra) => ({ groups: [], summary: { records: 1 }, guiasPerTarima: 100, planLimit: { limit: null, used: 7 }, ...extra })

  it('says how large groups split', () => {
    const notes = reviewNotesFor(definition, preview(), tEs)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain('100')
  })

  it('adds the plan usage when the plan has a limit', () => {
    const notes = reviewNotesFor(definition, preview({ planLimit: { limit: 5000, used: 4200 } }), tEs)
    expect(notes).toHaveLength(2)
    expect(notes[1]).toContain('4200')
    expect(notes[1]).toContain('5000')
  })

  it('warns when the limit is already reached', () => {
    const notes = reviewNotesFor(definition, preview({ planLimit: { limit: 100, used: 100 } }), tEs)
    expect(notes.at(-1)).toMatch(/alcanzado|límite/)
  })

  it('is empty for definitions without notes', () => {
    expect(reviewNotesFor({}, preview(), tEs)).toEqual([])
  })

  it('has no placeholders left in zh', () => {
    const tZh = (key) => zh[key]
    for (const note of reviewNotesFor(definition, preview({ planLimit: { limit: 100, used: 100 } }), tZh)) {
      expect(note).not.toMatch(/\{\w+\}/)
    }
  })
})

describe('hasPendingSync with the definition', () => {
  beforeEach(() => vi.clearAllMocks())

  it('blocks on DropScan scan queue items (kind)', () => {
    expect(hasPendingSync({ queue: [{ kind: 'scan' }], moduleQueue: [] }, definition)).toBe(true)
    expect(hasPendingSync({ queue: [{ kind: 'create_session' }], moduleQueue: [] }, definition)).toBe(true)
  })

  it('blocks on a queued weight update (type)', () => {
    expect(hasPendingSync({ queue: [], moduleQueue: [{ type: 'dropscan_peso_update' }] }, definition)).toBe(true)
  })

  it('ignores unrelated module items', () => {
    expect(hasPendingSync({ queue: [], moduleQueue: [{ type: 'inventario_session' }] }, definition)).toBe(false)
  })
})

describe('retry warning names the Tarimas screen', () => {
  it('uses Tarimas in es and the tray word in zh', () => {
    expect(definition.recordsScreenKey).toBe('import.screen.tarimas')
    expect(checkBeforeRetryText(tEs, definition)).toMatch(/en Tarimas \(/)
    expect(checkBeforeRetryText((k) => zh[k] || k, definition)).toContain('托盘')
  })
})
