import { describe, it, expect } from 'vitest'
import { weekStartOn, aggregateByPerson, dailySeries, semaforoCounts, metaPsOf, pisoPsOf, pickerExportRows, validatorExportRows, diasExportRows } from './utils'

const t = (k) => k
const S = { meta_obc: 23, meta_cajas: 400, piso_obc: 18, piso_cajas: 320, peso_obc: 2.25, peso_caja: 0.12 }

describe('productividad utils', () => {
  it('week of the bono starts on the configured day (saturday to friday by default)', () => {
    expect(weekStartOn('2026-12-18', 6)).toBe('2026-12-12')
    expect(weekStartOn('2026-12-19', 6)).toBe('2026-12-19')
    expect(weekStartOn('2026-12-19', 1)).toBe('2026-12-14')
  })
  it('meta and piso PS are rounded like the workbook', () => {
    expect(metaPsOf(S)).toBe(100)
    expect(pisoPsOf(S)).toBe(79)
  })
  it('aggregates rows per person with averages and green days', () => {
    const out = aggregateByPerson([
      { picker: 'A', obc: 10, cajas: 100, errores: 1, ps: 30, semaforo: 'rojo' },
      { picker: 'A', obc: 30, cajas: 500, errores: 0, ps: 130, semaforo: 'verde' },
      { picker: 'B', obc: 5, cajas: 50, errores: 0, ps: 15, semaforo: 'rojo' },
    ], 'picker')
    const a = out.find((p) => p.nombre === 'A')
    expect(a).toMatchObject({ dias: 2, obc: 40, cajas: 600, errores: 1, ps: 160, psPromedio: 80, cajasPromedio: 300, verdes: 1 })
  })
  it('computes validator boxes per active hour', () => {
    const [v] = aggregateByPerson([{ nombre: 'V', obc: 1, cajas: 300, horas_activas: 2 }, { nombre: 'V', obc: 1, cajas: 100, horas_activas: 2 }], 'nombre')
    expect(v.cajasHora).toBe(100)
  })
  it('day goals export keeps the note and the day type', () => {
    const rows = diasExportRows([{ fecha: '2026-12-14', meta_obc: 186, meta_cajas: 2100, real_obc: 150, real_cajas: 2100, avance_cajas: 1, presentes: 8, indice_carga: 0.82, tipo: 'normal', completa: true, nota: 'Ordenes del 16-17 Diciembre' }], t)
    expect(rows[1]).toEqual(['14/12/2026', 186, 2100, 150, 2100, 1, 8, 0.82, 'sprod.dias.tipo.normal', 'sprod.si', 'Ordenes del 16-17 Diciembre'])
  })
  it('builds a daily series from several reports', () => {
    const series = dailySeries({ s: [{ fecha: '2026-12-02', obc: 1, cajas: 5 }, { fecha: '2026-12-01', obc: 2, cajas: 3 }], v: [{ fecha: '2026-12-01', obc: 4, cajas: 9 }] })
    expect(series).toEqual([
      { fecha: '2026-12-01', s_obc: 2, s_cajas: 3, v_obc: 4, v_cajas: 9 },
      { fecha: '2026-12-02', s_obc: 1, s_cajas: 5 },
    ])
  })
  it('counts the traffic light', () => {
    expect(semaforoCounts([{ semaforo: 'verde' }, { semaforo: 'rojo' }, { semaforo: 'rojo' }, {}])).toEqual({ verde: 1, amarillo: 0, rojo: 2 })
  })
  it('export rows keep the report layout with a totals line', () => {
    const picker = pickerExportRows({ rows: [{ fecha: '2026-12-18', picker: 'A', obc: 2, cajas: 9, ps: 5.6, meta_ps: 100, cumple: false, semaforo: 'rojo', ranking: 1, cajas_hora: 1.1, errores: 0, asistencia: 'Asistió' }], totals: { obc: 2, cajas: 9, ps: 5.6 } }, t)
    expect(picker[0][0]).toBe('sprod.col.fecha')
    expect(picker[1].slice(0, 4)).toEqual(['18/12/2026', 'A', 2, 9])
    expect(picker.at(-1)).toEqual(['sprod.total', '', 2, 9, 5.6])
    const val = validatorExportRows({ rows: [{ fecha: '2026-12-18', nombre: 'M', obc: 3, cajas: 7, errores: 1, horas_activas: 2, cumple: true, productividad: 3.5, ranking: 1 }], totals: { obc: 3, cajas: 7, errores: 1 } }, 1000, t)
    expect(val[0]).toEqual(['sprod.metaDiaria', 1000])
    expect(val[2][6]).toBe('sprod.si')
  })
})
