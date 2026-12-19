import { describe, it, expect } from 'vitest'
import {
  DEFAULT_SETTINGS, normalizeSettings, weekStartOn, addDays, metaPs, pisoPs, dayFactor, scorePickerDay, rankBy,
  buildPickerReport, buildValidatorReport, weeklyBono,
} from '../modules/wms/utils/surtidoProductividad.js'

const S = DEFAULT_SETTINGS

describe('settings', () => {
  it('meta and piso in PS match the workbook (100 and 79)', () => {
    expect(Math.round(metaPs(S))).toBe(100)
    expect(Math.round(pisoPs(S))).toBe(79)
  })
  it('keeps defaults for missing, empty or invalid values', () => {
    const out = normalizeSettings({ meta_obc: '30', meta_cajas: '', peso_caja: 'x', tope_ps: -5, nope: 9 })
    expect(out.meta_obc).toBe(30)
    expect(out.meta_cajas).toBe(S.meta_cajas)
    expect(out.peso_caja).toBe(S.peso_caja)
    expect(out.tope_ps).toBe(S.tope_ps)
    expect(out.nope).toBeUndefined()
  })
})

describe('scorePickerDay (values taken from the workbook rows)', () => {
  // 2026-12-14 es lunes; 2026-12-19 es sabado.
  it('Moises 37 OBC 575 cajas = 152.25 PS, verde, pays 177.75 like the workbook', () => {
    const r = scorePickerDay({ fecha: '2026-12-14', obc: 37, cajas: 575, errores: 0, meta_obc: 23, meta_cajas: 400 }, S)
    expect(r.ps).toBe(152.25)
    expect(r.semaforo).toBe('verde')
    expect(r.pago_productividad).toBeCloseTo(177.75, 2)
  })
  it('amarillo between piso and meta and rojo below piso', () => {
    expect(scorePickerDay({ fecha: '2026-12-14', obc: 18, cajas: 400, errores: 0, meta_obc: 23, meta_cajas: 400 }, S).semaforo).toBe('amarillo')
    expect(scorePickerDay({ fecha: '2026-12-14', obc: 5, cajas: 100, errores: 0, meta_obc: 23, meta_cajas: 400 }, S).semaforo).toBe('rojo')
  })
  it('errors subtract PS and saturday halves meta, piso and tope', () => {
    expect(scorePickerDay({ fecha: '2026-12-14', obc: 10, cajas: 100, errores: 2, meta_obc: 23, meta_cajas: 400 }, S).ps).toBe(24.5)
    expect(dayFactor('2026-12-19', S)).toBe(0.5)
    const sat = scorePickerDay({ fecha: '2026-12-19', obc: 12, cajas: 200, errores: 0, meta_obc: 23, meta_cajas: 400 }, S)
    expect(sat.meta_ps).toBe(50)
    expect(sat.semaforo).toBe('verde')
  })
  it('pays nothing below piso and caps at tope', () => {
    expect(scorePickerDay({ fecha: '2026-12-14', obc: 5, cajas: 100, errores: 0, meta_obc: 23, meta_cajas: 400 }, S).pago_productividad).toBe(0)
    const huge = scorePickerDay({ fecha: '2026-12-14', obc: 200, cajas: 5000, errores: 0, meta_obc: 23, meta_cajas: 400 }, S)
    expect(huge.pago_productividad).toBeCloseTo(21 + 80 * 3, 1)
  })
})

describe('ranking and reports', () => {
  it('shares rank on ties like the workbook', () => {
    expect(rankBy([10, 30, 30, 5], (v) => v)).toEqual([3, 1, 1, 4])
  })
  it('ranks each day apart and totals the report', () => {
    const rep = buildPickerReport([
      { fecha: '2026-12-14', picker: 'A', obc: 20, cajas: 94, errores: 0 },
      { fecha: '2026-12-14', picker: 'B', obc: 42, cajas: 659, errores: 0 },
      { fecha: '2026-12-15', picker: 'A', obc: 1, cajas: 1, errores: 0 },
    ], S)
    expect(rep.rows.map((r) => [r.picker, r.ranking])).toEqual([['A', 2], ['B', 1], ['A', 1]])
    expect(rep.totals.obc).toBe(63)
    expect(rep.totals.cajas).toBe(754)
  })
  it('validators: cumple against the meta and productivity per active hour', () => {
    const rep = buildValidatorReport([
      { fecha: '2026-12-18', nombre: 'MARIANA', obc: 108, cajas: 672, errores: 0, horas_activas: 2 },
      { fecha: '2026-12-18', nombre: 'JOVANI', obc: 40, cajas: 888, errores: 0, horas_activas: 4 },
      { fecha: '2026-12-18', nombre: 'SIN HORAS', obc: 1, cajas: 1000, errores: 0, horas_activas: 0 },
    ], S)
    const by = Object.fromEntries(rep.rows.map((r) => [r.nombre, r]))
    expect(by.MARIANA.productividad).toBe(336)
    expect(by.MARIANA.ranking).toBe(1)
    expect(by.JOVANI.ranking).toBe(2)
    expect(by['SIN HORAS'].cumple).toBe(true)
    expect(by.MARIANA.cumple).toBe(false)
    expect(rep.totals.cajas).toBe(1000 + 672 + 888)
  })
})

describe('weeklyBono', () => {
  const day = (fecha, ps, extra = {}) => ({ fecha, ps, factor: dayFactor(fecha, S), piso_ps: 79 * dayFactor(fecha, S), pago_productividad: 20, asistencia: 'Asistió', ...extra })
  it('pays productivity plus the closing bag, capped by the weekly limit', () => {
    const r = weeklyBono([day('2026-12-14', 120), day('2026-12-15', 110)], S)
    expect(r.estatus).toBe('paga')
    expect(r.productividad).toBe(40)
    expect(r.compromiso).toBe(20)
    expect(r.bono).toBe(60)
    expect(weeklyBono([day('2026-12-14', 120, { pago_productividad: 5000 })], S).bono).toBe(S.tope_semanal)
  })
  it('locks the bono on an unjustified absence or a low weekly average', () => {
    expect(weeklyBono([day('2026-12-14', 120), day('2026-12-15', 0, { asistencia: 'Falta injustificada' })], S).estatus).toBe('sin_bono_falta')
    expect(weeklyBono([day('2026-12-14', 40)], S).estatus).toBe('sin_bono_promedio')
    expect(weeklyBono([], S).estatus).toBe('sin_captura')
    expect(weeklyBono([day('2026-12-14', 120)], S, { participa: false }).bono).toBe(0)
  })
  it('divides the saturday PS by its factor in the average and pays the closing bag only at or above the piso', () => {
    const sat = day('2026-12-19', 45)
    expect(weeklyBono([sat], S).ps_promedio).toBe(90)
    expect(weeklyBono([day('2026-12-14', 100, { piso_ps: 79 })], S).compromiso).toBe(10)
    expect(weeklyBono([day('2026-12-14', 50, { piso_ps: 79 })], S).compromiso).toBe(0)
  })
})

describe('semana de bono', () => {
  it('runs saturday to friday by default and moves with the configured start day', () => {
    expect(S.semana_inicio).toBe(6)
    expect(weekStartOn('2026-12-18', 6)).toBe('2026-12-12') // viernes -> sabado anterior
    expect(weekStartOn('2026-12-19', 6)).toBe('2026-12-19') // el sabado abre semana
    expect(weekStartOn('2026-12-19', 1)).toBe('2026-12-14') // lunes
    expect(addDays('2026-12-19', 6)).toBe('2026-12-25')
  })
  it('keeps the start day an integer from 0 to 6', () => {
    expect(normalizeSettings({ semana_inicio: 3 }).semana_inicio).toBe(3)
    expect(normalizeSettings({ semana_inicio: 9 }).semana_inicio).toBe(6)
    expect(normalizeSettings({ semana_inicio: 1.5 }).semana_inicio).toBe(6)
  })
})

describe('meta del dia', () => {
  it('uses the day goal and keeps the piso proportional', () => {
    const r = scorePickerDay({ fecha: '2026-12-14', obc: 12, cajas: 200, errores: 0, meta_obc: 12, meta_cajas: 200 }, S)
    expect(r.meta_ps).toBe(51)
    expect(r.piso_ps).toBe(Math.round(79 * (51 / 100)))
    expect(r.meta_obc_dia).toBe(12)
    expect(r.semaforo).toBe('verde')
  })
  it('without a manual goal for the day there is no semaforo, goal or pay, only points', () => {
    const r = scorePickerDay({ fecha: '2026-12-14', obc: 20, cajas: 300, errores: 1 }, S)
    expect(r).toMatchObject({ ps: 76, semaforo: 'sin_meta', cumple: null, meta_ps: null, piso_ps: null, pago_productividad: 0 })
  })
})
