import { describe, it, expect } from 'vitest'
import { buildRows } from './etiquetado'
import { applyFilters, visibleRows, emptyFilters, UNASSIGNED } from './filters'

const needs = { logisticsTrackNo: 'NEW', thirdOrderNo: 'OLD' }
const rec = (n, extra = {}) => ({ outboundOrderNo: n, ...needs, outboundTime: '2026-12-10 10:00:00', ...extra })
const rows = buildRows([rec('A1'), rec('A2', { receiverName: 'Tienda Norte' }), rec('A3'), rec('A4', { outboundTime: '2026-11-01 10:00:00' })], {
  vaMap: {
    A2: { status: 'assigned', members: [{ id: 1, nombre: 'ANA' }] },
    A3: { status: 'completed', assigned_at: '2026-12-29T16:00:00Z', completed_at: '2026-12-30T23:40:00Z', members: [{ id: 1, nombre: 'ANA' }, { id: 2, nombre: 'LUIS' }] },
  },
  trackingMap: { A1: { status: 'complete' } },
})
const f = (over) => ({ ...emptyFilters, ...over })

describe('filters', () => {
  it('filters by operator including team orders, and by unassigned', () => {
    expect(applyFilters(rows, f({ operators: ['LUIS'] })).map((r) => r.obc)).toEqual(['A3'])
    expect(applyFilters(rows, f({ operators: ['ANA'] })).map((r) => r.obc)).toEqual(['A2', 'A3'])
    expect(applyFilters(rows, f({ operators: [UNASSIGNED] })).map((r) => r.obc)).toEqual(['A1', 'A4'])
  })
  it('filters by date range, but searching ignores the range', () => {
    expect(applyFilters(rows, f({ dateFrom: '2026-12-01', dateTo: '2026-12-31' })).map((r) => r.obc)).toEqual(['A1', 'A2', 'A3'])
    expect(applyFilters(rows, f({ dateFrom: '2026-12-01', search: 'a4' })).map((r) => r.obc)).toEqual(['A4'])
  })
  it('searches by order, destination and operator', () => {
    expect(applyFilters(rows, f({ search: 'norte' })).map((r) => r.obc)).toEqual(['A2'])
    expect(applyFilters(rows, f({ search: 'luis' })).map((r) => r.obc)).toEqual(['A3'])
  })
  it('filters by surtido state', () => {
    expect(applyFilters(rows, f({ surtido: 'done' })).map((r) => r.obc)).toEqual(['A1'])
    expect(applyFilters(rows, f({ surtido: 'pending' })).map((r) => r.obc)).toEqual(['A2', 'A3', 'A4'])
  })
  it('returns the tab rows and counters that respect the other filters', () => {
    const v = visibleRows(rows, f({ tab: 'pendientes', dateFrom: '2026-12-01' }))
    expect(v.rows.map((r) => r.obc)).toEqual(['A1'])
    expect(v.counts).toEqual({ pendientes: 1, asignadas: 1, anomalias: 0, completadas: 1, todas: 3 })
  })
  it('cuts the completed tab by finish date, not by delivery or assignment', () => {
    const day = (d, over) => f({ tab: 'completadas', dateFrom: d, dateTo: d, ...over })
    const obcs = (filters) => visibleRows(rows, filters).rows.map((r) => r.obc)
    expect(obcs(day('2026-12-30'))).toEqual(['A3'])
    expect(obcs(day('2026-12-10'))).toEqual([])
    expect(obcs(day('2026-12-29'))).toEqual([])
    expect(obcs(day('2026-12-10', { dateBy: 'delivery' }))).toEqual(['A3'])
    expect(obcs(day('2026-12-29', { dateBy: 'assigned' }))).toEqual(['A3'])
  })
  it('counts each tab with the date it uses when opened', () => {
    const v = visibleRows(rows, f({ tab: 'pendientes', dateFrom: '2026-12-30', dateTo: '2026-12-30' }))
    expect(v.rows).toEqual([])
    expect(v.counts).toMatchObject({ pendientes: 0, completadas: 1, todas: 0 })
  })
})
