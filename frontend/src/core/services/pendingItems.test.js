import { describe, it, expect } from 'vitest'
import { summarizePayload, listForeignItems, buildExportSheets, formatReasonTime } from './pendingItems'

const A = { tenantId: 'acme', userId: 1 }
const B = { tenantId: 'acme', userId: 2 }

describe('summarizePayload', () => {
  it('shows code or guide when present', () => {
    expect(summarizePayload({ type: 'dropscan_scan', payload: { codigo_guia: 'G1', sessionId: 3 } })).toContain('G1')
    expect(summarizePayload({ type: 'despacho_folio_scan', payload: { folioId: 'f', body: { codigo_caja: 'C9' } } })).toContain('C9')
    expect(summarizePayload({ type: 'surtido_event', payload: { codigo: 'K1' } })).toContain('K1')
  })
  it('falls back to a short json and never throws', () => {
    expect(summarizePayload({ type: 'x', payload: { a: 1 } })).toContain('a')
    expect(summarizePayload({ type: 'x', payload: null })).toBe('')
    expect(summarizePayload(null)).toBe('')
  })
})

describe('listForeignItems', () => {
  it('lists stamped items of someone else across all four stores', () => {
    const out = listForeignItems({
      queue: [{ id: 1, kind: 'scan', codigo_guia: 'G', owner: B }, { id: 2, kind: 'scan', owner: A }, { id: 3, kind: 'scan' }],
      moduleQueue: [{ id: 4, type: 'surtido_event', payload: {}, owner: B }],
      surtido: [{ key: 'k1', kind: 'scan', payload: {}, owner: B }],
      inventario: [{ key: 'k2', payload: {}, owner: B }],
    }, A)
    expect(out.map((i) => `${i.source}:${i.ref}`)).toEqual(['queue:1', 'moduleQueue:4', 'surtido:k1', 'inventario:k2'])
    expect(out.every((i) => i.owner)).toBe(true)
  })
})

describe('buildExportSheets', () => {
  it('builds text rows for letters and a second sheet for foreign items', () => {
    const sheets = buildExportSheets({
      letters: [{ id: 1, type: 'dropscan_scan', payload: { codigo_guia: '00123' }, reason: 'rechazado', at: 1700000000000 }],
      foreign: [{ source: 'queue', ref: 1, type: 'dropscan_scan', summary: 'G9', owner: B, at: 1700000000000 }],
    })
    expect(sheets).toHaveLength(2)
    expect(sheets[0].rows[0]).toHaveLength(sheets[0].rows[1].length)
    expect(sheets[0].rows[1].every((c) => typeof c === 'string')).toBe(true)
    expect(sheets[0].rows[1].join(' ')).toContain('00123')
    expect(sheets[1].rows[1].join(' ')).toContain('G9')
  })

  it('omits the second sheet when there are no foreign items', () => {
    expect(buildExportSheets({ letters: [], foreign: [] })).toHaveLength(1)
  })

  it('formatReasonTime returns an empty string for bad input', () => {
    expect(formatReasonTime(undefined)).toBe('')
  })
})
