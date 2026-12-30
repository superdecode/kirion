import { describe, it, expect } from 'vitest'
import { initialAnswer, readAnswer } from './completionDecision'

const q = { cancelled: false, cajas_faltantes: ['A', 'B'], cajas: 10, sku_etiquetas: 100 }

describe('completion decision answer', () => {
  it('proposes a partial completion with the missing boxes and proportional SKU labels', () => {
    expect(readAnswer(q, initialAnswer(q)).decision).toEqual({ tipo: 'parcial', cajas_descontadas: 2, sku_descontadas: 20 })
  })
  it('respects typed amounts and blocks amounts above the order or a zero discount', () => {
    const a = initialAnswer(q)
    expect(readAnswer(q, { ...a, sku: '5' }).decision.sku_descontadas).toBe(5)
    expect(readAnswer(q, { ...a, boxes: '11' }).decision).toBeNull()
    expect(readAnswer(q, { ...a, boxes: '0' }).decision).toBeNull()
    expect(readAnswer(q, { ...a, boxes: '' }).decision).toBeNull()
    expect(readAnswer(q, { ...a, boxes: '', tipo: 'total' }).decision).toEqual({ tipo: 'total' })
  })
  it('never answers a cancelled order by itself', () => {
    const c = { ...q, cancelled: true }
    expect(readAnswer(c, initialAnswer(c)).decision).toBeNull()
    expect(readAnswer(c, { ...initialAnswer(c), procesada: false }).decision).toEqual({ procesada: false })
  })
})
