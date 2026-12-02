import 'fake-indexeddb/auto'
import { describe, it, expect, vi } from 'vitest'

// The offline store pulled in by the service needs a working localStorage in node.
vi.hoisted(() => {
  const mem = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)) },
      removeItem: (k) => { mem.delete(k) },
    },
  })
})

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('../../WmsHub/services/googleSheetsService', () => ({
  getOutboundList: vi.fn(), findOrderByBarcode: vi.fn(), findAllOrdersByBarcode: vi.fn(),
}))

import es from '../../../core/stores/locales/es.js'
import zh from '../../../core/stores/locales/zh.js'
import { errorText, hasPendingSync, checkBeforeRetryText, previewCellValue, reviewNotesFor } from '../../../core/import/importFlow'
import { buildTemplateWorkbook } from '../../../core/import/buildTemplate'
import { despachoImportDefinition as definition } from './despachoImportDefinition'
import { DESPACHO_CELL_LIMITS } from './despachoImportLimits'
import * as XLSX from 'xlsx'

const tEs = (key) => es[key] || `MISSING:${key}`

// Every code the backend can answer (row, folio and request level).
const BACKEND_ROW_CODES = [
  'REQUIRED', 'BAD_TIPO', 'UNKNOWN_CONDUCTOR', 'AMBIGUOUS_CONDUCTOR', 'UNKNOWN_UNIDAD', 'AMBIGUOUS_UNIDAD',
  'BAD_DATE', 'FUTURE_DATE', 'UNKNOWN_OPERATOR', 'BAD_CODE', 'DUPLICATE_IN_FILE', 'DUPLICATE_CROSS_FOLIO',
  'DUPLICATE_ORDER_BOX', 'BAD_ORDER', 'ORDER_CANCELLED', 'ORDER_IN_ACTIVE_FOLIO', 'MIXED_HEADER',
  'PLAN_LIMIT_REACHED', 'GROUP_REJECTED', 'IMPORT_FAILED', 'NOT_PROCESSED',
]
const BACKEND_REQUEST_CODES = ['NO_ROWS', 'TOO_MANY_ROWS', 'INVALID_ROWS', 'IMPORT_FAILED']
const HEADERS = [
  'referencia', 'tipo*', 'conductor*', 'unidad*', 'fecha_salida*', 'destino', 'orden_salida',
  'codigo_caja*', 'fecha_hora*', 'operador*', 'tarima_ref',
]

describe('shape', () => {
  it('declares the template columns in order with their required flags', () => {
    expect(definition.id).toBe('despacho')
    expect(definition.templateName).toMatch(/\.xlsx$/)
    expect(definition.columns.map((c) => `${c.key}${c.required ? '*' : ''}`)).toEqual(HEADERS)
    expect(definition.columns[0].example).toBe('EJEMPLO')
  })

  it('applies the shared cell limits to every column', () => {
    for (const { key, maxLength } of definition.columns) expect(maxLength).toBe(DESPACHO_CELL_LIMITS[key])
  })

  it('identifies created records by folio_numero', () => {
    expect(definition.getRecordCode({ reference: 'R', folio_numero: 'DSP-20261201-01', rows: 3 }))
      .toBe('DSP-20261201-01')
  })

  it('sends rows as they are (no lookup)', () => {
    expect(definition.prepareRows).toBeUndefined()
  })

  it('names the Folios screen', () => {
    expect(definition.recordsScreenKey).toBe('import.despacho.screen')
  })
})

describe('texts', () => {
  it('has Spanish and Chinese text for every help, rule and column key', () => {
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
    const text = XLSX.utils.sheet_to_csv(buildTemplateWorkbook(definition, tEs).Sheets.Instrucciones)
    expect(text).not.toContain('MISSING:')
    expect(text).toMatch(/por_orden/)
    expect(text).toMatch(/por_destino/)
    expect(text).toMatch(/nombre/)
    expect(text).toMatch(/AAAA-MM-DD HH:MM/)
    expect(text).toMatch(/AAAA-MM-DD[^ H]/)
    expect(text).toMatch(/correo/)
    expect(text).toMatch(/referencia/)
    expect(text).toMatch(/cancelad/)
    expect(text).toMatch(/otro folio/)
    expect(text).toMatch(/cerrados/)
    expect(text).toMatch(/no se pueden deshacer/)
    expect(text).toMatch(/Reabrir/)
    expect(text).toMatch(/eliminar/)
  })

  it('builds the data sheet with the headers in order', () => {
    const [header] = XLSX.utils.sheet_to_json(buildTemplateWorkbook(definition, tEs).Sheets.Datos, { header: 1 })
    expect(header).toEqual(HEADERS)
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

  it('has TOO_LONG in the module codes', () => {
    expect(errorText(tEs, 'TOO_LONG', definition.errorKeys)).toMatch(/255/)
  })
})

describe('preview columns', () => {
  const group = { record: { boxCount: 12, orderCount: 3 } }
  const first = {
    tipo: 'por_orden', conductor: 'Juan', unidad: 'ABC-123', fecha_salida: '2026-12-01', destino: 'CDMX',
  }
  const byKey = Object.fromEntries(definition.previewColumns.map((c) => [c.key, c]))

  it('reads header data from the first row and the counts from the record', () => {
    expect(previewCellValue(byKey.tipo, group, first)).toBe('por_orden')
    expect(previewCellValue(byKey.conductor, group, first)).toBe('Juan')
    expect(previewCellValue(byKey.unidad, group, first)).toBe('ABC-123')
    expect(previewCellValue(byKey.fecha_salida, group, first)).toBe('2026-12-01')
    expect(previewCellValue(byKey.ordenes, group, first)).toBe('3')
    expect(previewCellValue(byKey.cajas, group, first)).toBe('12')
  })

  it('falls back to a dash', () => {
    expect(previewCellValue(byKey.conductor, group, undefined)).toBe('-')
    expect(previewCellValue(byKey.cajas, { record: null }, first)).toBe('-')
  })
})

describe('instructions (M1 to M6 notes)', () => {
  const NEW = ['limite', 'inactivos', 'medianoche', 'numeros', 'completos', 'reportes']
    .map((name) => `import.despacho.rule.${name}`)

  it('lists the new rules after the existing ones, each with es and zh text', () => {
    for (const key of NEW) {
      expect(definition.instructionKeys).toContain(key)
      expect(es[key], key).toBeTruthy()
      expect(zh[key], key).toMatch(/[一-鿿]/)
    }
    expect(definition.instructionKeys.indexOf(NEW[0])).toBeGreaterThan(definition.instructionKeys.indexOf('import.despacho.rule.deshacer'))
  })

  it('says imports count toward the limit and that a full limit blocks live creation', () => {
    expect(es['import.despacho.rule.limite']).toMatch(/cuent/)
    expect(es['import.despacho.rule.limite']).toMatch(/bloque/)
  })

  it('says inactive drivers, units and users cannot be used', () => {
    expect(es['import.despacho.rule.inactivos']).toMatch(/inactiv/)
    expect(es['import.despacho.rule.inactivos']).toMatch(/reactív/)
  })

  it('says a folio scanned across midnight splits per day without referencia', () => {
    expect(es['import.despacho.rule.medianoche']).toMatch(/medianoche/)
    expect(es['import.despacho.rule.medianoche']).toMatch(/referencia/)
  })

  it('says folio numbers carry the import date', () => {
    expect(es['import.despacho.rule.numeros']).toMatch(/fecha de la importaci/)
  })

  it('describes the complete look of imported folios and the report effect', () => {
    expect(es['import.despacho.rule.completos']).toMatch(/100/)
    expect(es['import.despacho.rule.completos']).toMatch(/destinatario/)
    expect(es['import.despacho.rule.reportes']).toMatch(/promedio/)
    expect(es['import.despacho.rule.reportes']).toMatch(/d.a de la importaci/)
  })

  it('por_destino may split an order, por_orden may not (cajas text)', () => {
    expect(es['import.despacho.rule.cajas']).toMatch(/por_destino/)
    expect(es['import.despacho.rule.cajas']).toMatch(/por_orden/)
    expect(zh['import.despacho.rule.cajas']).toMatch(/por_destino/)
  })
})

describe('review notes', () => {
  const preview = (planLimit) => ({ groups: [], summary: { records: 1 }, planLimit })

  it('is empty without a plan limit', () => {
    expect(reviewNotesFor(definition, preview({ limit: null, used: 7 }), tEs)).toEqual([])
  })

  it('shows the plan usage', () => {
    const notes = reviewNotesFor(definition, preview({ limit: 50, used: 12 }), tEs)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain('12')
    expect(notes[0]).toContain('50')
  })

  it('warns when the limit is already reached', () => {
    const notes = reviewNotesFor(definition, preview({ limit: 50, used: 50 }), tEs)
    expect(notes).toHaveLength(2)
    expect(notes[1]).toMatch(/alcanzado/)
  })

  it('has no placeholders left in zh', () => {
    const tZh = (key) => zh[key]
    const cases = [
      { limit: 50, used: 50 },
      { limit: 50, used: 12, remaining: 38, requested: 38, rejected: 0 },
      { limit: 50, used: 12, remaining: 38, requested: 40, rejected: 2 },
    ]
    for (const planLimit of cases) {
      for (const note of reviewNotesFor(definition, preview(planLimit), tZh)) {
        expect(note).not.toMatch(/\{\w+\}/)
      }
    }
  })

  it('M3: only the usage when the import leaves allowance', () => {
    const notes = reviewNotesFor(definition, preview({ limit: 50, used: 12, remaining: 38, requested: 5, rejected: 0 }), tEs)
    expect(notes).toHaveLength(1)
  })

  it('M3: warns when the import uses all the remaining allowance and says live creation will be blocked', () => {
    const notes = reviewNotesFor(definition, preview({ limit: 50, used: 12, remaining: 38, requested: 38, rejected: 0 }), tEs)
    expect(notes).toHaveLength(2)
    expect(notes[1]).toContain('38')
    expect(notes[1]).toMatch(/bloque/)
  })

  it('M3: warns when the import exceeds the allowance and how many folios will not be imported', () => {
    const notes = reviewNotesFor(definition, preview({ limit: 50, used: 12, remaining: 38, requested: 40, rejected: 2 }), tEs)
    expect(notes).toHaveLength(2)
    expect(notes[1]).toContain('2')
    expect(notes[1]).toContain('38')
  })

  it('M3: the zh warnings are real Chinese text', () => {
    const tZh = (key) => zh[key]
    const notes = reviewNotesFor(definition, preview({ limit: 50, used: 12, remaining: 38, requested: 40, rejected: 2 }), tZh)
    expect(notes[1]).toMatch(/[一-鿿]/)
  })
})

describe('hasPendingSync with the definition', () => {
  const owner = { tenantId: 't', userId: 1 }
  const item = (type, own = owner) => ({ type, owner: own })

  it('blocks on each unsynced Despacho capture type of this user', () => {
    expect(definition.pendingQueueTypes).toEqual(['despacho_create_folio', 'despacho_order_scan', 'despacho_folio_scan'])
    for (const type of definition.pendingQueueTypes) {
      expect(hasPendingSync({ queue: [], moduleQueue: [item(type)] }, definition, owner)).toBe(true)
    }
  })

  it('ignores items of another user', () => {
    const other = { tenantId: 't', userId: 2 }
    expect(hasPendingSync({ queue: [], moduleQueue: [item('despacho_folio_scan', other)] }, definition, owner)).toBe(false)
  })

  it('ignores unrelated module items and the scan queue', () => {
    expect(hasPendingSync({ queue: [{ kind: 'scan' }], moduleQueue: [item('inventario_session')] }, definition, owner)).toBe(false)
  })
})

describe('retry warning names the Folios screen', () => {
  it('uses Folios in es and the dispatch word in zh', () => {
    expect(checkBeforeRetryText(tEs, definition)).toMatch(/en Folios de Despacho \(/)
    expect(checkBeforeRetryText((k) => zh[k] || k, definition)).toContain('发货单')
  })
})
