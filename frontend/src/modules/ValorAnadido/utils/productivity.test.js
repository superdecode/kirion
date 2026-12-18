import { describe, it, expect } from 'vitest'
import { formatCredit, weekStart, weekEnd, addDaysKey, sortPeople, dayValue, weekValue, dayExportRows, weekExportRows } from './productivity'

const t = (k) => k

describe('productivity helpers', () => {
  it('rounds only for display and keeps missing data as null', () => {
    expect(formatCredit(1 / 3)).toBe('0.33')
    expect(formatCredit('40')).toBe('40')
    expect(formatCredit(null)).toBeNull()
  })
  it('computes Monday to Sunday weeks', () => {
    expect(weekStart('2026-12-20')).toBe('2026-12-14')
    expect(weekEnd('2026-12-14')).toBe('2026-12-20')
    expect(addDaysKey('2026-12-14', -7)).toBe('2026-12-07')
  })
  it('sorts from highest to lowest and filters by person', () => {
    const people = [{ nombre: 'LUIS', ordenes: 1 }, { nombre: 'ANA', ordenes: 3 }, { nombre: 'ROSA', ordenes: 2 }]
    expect(sortPeople(people, { valueOf: dayValue }).map((p) => p.nombre)).toEqual(['ANA', 'ROSA', 'LUIS'])
    expect(sortPeople(people, { search: 'ro', valueOf: dayValue }).map((p) => p.nombre)).toEqual(['ROSA'])
    const weekly = [{ nombre: 'A', total: { cajas: null } }, { nombre: 'B', total: { cajas: 5 } }]
    expect(sortPeople(weekly, { metric: 'cajas', valueOf: weekValue }).map((p) => p.nombre)).toEqual(['B', 'A'])
  })
  it('builds export rows with totals', () => {
    const day = { people: [{ nombre: 'ANA', ordenes: 1 / 3, cajas: 2, piezas: null, individuales: 0, equipo: 1, asignadas: 2 }], total: { ordenes: 1, cajas: 6, piezas: null } }
    const rows = dayExportRows(day, t)
    expect(rows[1]).toEqual(['ANA', '0.33', '2', '', 0, 1, 2])
    expect(rows[2][1]).toBe('1')
    const week = { days: ['2026-12-14', '2026-12-15'], people: [{ nombre: 'ANA', days: { '2026-12-14': { ordenes: 1 } }, total: { ordenes: 1 } }], dayTotals: { '2026-12-14': { ordenes: 1 }, '2026-12-15': { ordenes: 0 } }, total: { ordenes: 1 } }
    expect(weekExportRows(week, 'ordenes', t)[1]).toEqual(['ANA', '1', '', '1'])
  })
})
