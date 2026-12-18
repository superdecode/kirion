import { buildSummary } from '../modules/wms/utils/valorAnadidoReports.js'
import { describe, it, expect } from 'vitest'
import {
  parseOrderList, normalizeMembers, shareOf, roundForDisplay, normalizeOrdersPayload, normalizeReason, optionalCount,
} from '../modules/wms/utils/valorAnadido.js'
import { weekStartOf, addDaysToKey, isDateKey, buildDayView, buildWeekView } from '../modules/wms/utils/valorAnadidoReports.js'

describe('parseOrderList', () => {
  it('accepts newlines, commas, semicolons, tabs and spaces and removes duplicates', () => {
    const text = 'OBC1\nOBC2, OBC3\tOBC4  OBC5;obc1\r\n\nOBC2'
    expect(parseOrderList(text)).toEqual(['OBC1', 'OBC2', 'OBC3', 'OBC4', 'OBC5'])
  })
  it('handles empty input and arrays', () => {
    expect(parseOrderList('')).toEqual([])
    expect(parseOrderList(null)).toEqual([])
    expect(parseOrderList(['A1', 'A2 A3'])).toEqual(['A1', 'A2', 'A3'])
  })
})

describe('members and payload validation', () => {
  it('rejects empty or invalid members and removes repeated ones', () => {
    expect(normalizeMembers([])).toEqual({ error: 'members_required' })
    expect(normalizeMembers([{ id: 'x' }])).toEqual({ error: 'member_invalid' })
    expect(normalizeMembers([{ id: 1, nombre: ' ANA ' }, { id: 1, nombre: 'ANA' }, { id: 2, nombre: 'LUIS' }]).members)
      .toEqual([{ id: 1, nombre: 'ANA' }, { id: 2, nombre: 'LUIS' }])
  })
  it('normalizes orders without inventing quantities', () => {
    const { orders } = normalizeOrdersPayload([{ obc: ' A1 ', cajas: '4' }, 'a1', { obc: 'B2', requiere_etiquetado: false, piezas: 'x' }])
    expect(orders).toEqual([
      { obc: 'A1', requiere_etiquetado: true, cajas: 4, piezas: null },
      { obc: 'B2', requiere_etiquetado: false, cajas: null, piezas: null },
    ])
    expect(normalizeOrdersPayload([]).error).toBe('orders_required')
    expect(optionalCount(null)).toBeNull()
  })
  it('requires a reason within the limit', () => {
    expect(normalizeReason('  ')).toBeNull()
    expect(normalizeReason('se escaneo por error')).toBe('se escaneo por error')
    expect(normalizeReason('x'.repeat(501))).toBeNull()
  })
})

describe('team share', () => {
  it('splits one order into equal parts and keeps full precision', () => {
    expect(shareOf(1)).toBe(1)
    expect(shareOf(3)).toBeCloseTo(1 / 3, 15)
    expect(shareOf(0)).toBe(0)
    expect(roundForDisplay(shareOf(3))).toBe(0.33)
    expect(shareOf(3) * 3).toBeCloseTo(1, 12)
  })
})

describe('week helpers', () => {
  it('finds the Monday of the week (Monday to Sunday)', () => {
    expect(weekStartOf('2026-12-14')).toBe('2026-12-14') // lunes
    expect(weekStartOf('2026-12-20')).toBe('2026-12-14') // domingo
    expect(weekStartOf('2026-12-15')).toBe('2026-12-14')
    expect(addDaysToKey('2026-12-30', 3)).toBe('2027-01-02')
    expect(isDateKey('2026-02-30')).toBe(false)
  })
})

describe('report views', () => {
  const rows = [
    { operador_id: 1, nombre: 'ANA', day: '2026-12-14', ordenes: '1.3333333333333333', cajas: '6', piezas: null, individuales: 1, equipo: 1 },
    { operador_id: 2, nombre: 'LUIS', day: '2026-12-14', ordenes: '0.3333333333333333', cajas: '2', piezas: null, individuales: 0, equipo: 1 },
    { operador_id: 2, nombre: 'LUIS', day: '2026-12-15', ordenes: '1', cajas: null, piezas: null, individuales: 1, equipo: 0 },
  ]
  const totals = { ordenes: 3, cajas: '8', piezas: null }
  it('orders people from highest to lowest and adds pending assigned orders', () => {
    const view = buildDayView({ rows: rows.slice(0, 2), totals: { ordenes: 2, cajas: '8', piezas: null }, pending: [{ operador_id: 3, nombre: 'ROSA', asignadas: 4 }] })
    expect(view.people.map((p) => p.nombre)).toEqual(['ANA', 'LUIS', 'ROSA'])
    expect(view.people[2]).toMatchObject({ ordenes: 0, asignadas: 4 })
  })
  it('builds the week with day columns and totals that match', () => {
    const view = buildWeekView({ rows, totals }, '2026-12-14')
    expect(view.days).toHaveLength(7)
    expect(view.people[0].nombre).toBe('ANA')
    expect(view.people.find((p) => p.nombre === 'LUIS').total.ordenes).toBeCloseTo(1.3333333333333333, 12)
    expect(view.dayTotals['2026-12-14'].ordenes).toBeCloseTo(1.6666666666666666, 12)
    expect(view.people[0].total.piezas).toBeNull()
  })
})

describe('daily summary', () => {
  const two = [{ id: 1, nombre: 'ANA' }, { id: 2, nombre: 'LUIS' }]
  const rows = [
    { day: '2026-12-14', members: two, box_labels: 10, sku_on: true, sku_code: 'A1, B2', sku_etiquetas: 30 },
    { day: '2026-12-14', members: [two[0]], box_labels: 0, sku_on: true, sku_code: 'A1', sku_etiquetas: null },
    { day: '2026-12-15', members: [two[1]], box_labels: 6, sku_on: false, sku_code: null, sku_etiquetas: null },
  ]
  const data = buildSummary(rows, '2026-12-14', '2026-12-16')

  it('adds box and SKU labels and divides by the people who worked that day', () => {
    expect(data.days[0]).toMatchObject({ ordenes: 2, etiquetasCaja: 10, skus: 2, etiquetasSku: 30, etiquetas: 40, personas: 2, productividad: 20, skuSinCantidad: 1 })
    expect(data.days[2]).toMatchObject({ ordenes: 0, etiquetas: 0, personas: 0, productividad: null })
  })
  it('averages only the days with work and splits credit per person', () => {
    expect(data.total.productividad).toBe(13)
    expect(data.total).toMatchObject({ ordenes: 3, etiquetas: 46, personas: 2 })
    expect(data.people.find((p) => p.nombre === 'ANA')).toMatchObject({ ordenes: 1.5, etiquetas: 20 })
  })
})
