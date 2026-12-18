import { describe, it, expect } from 'vitest'
import es from './es.js'
import zh from './zh.js'
import valorAnadidoEs from './valorAnadido.es.js'

const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')

describe('Valor Anadido i18n', () => {
  it('every Spanish key has a Chinese translation', () => {
    const missing = Object.keys(valorAnadidoEs).filter((key) => !zh[key])
    expect(missing).toEqual([])
  })
  it('keeps the same placeholders in both languages', () => {
    const wrong = Object.keys(valorAnadidoEs).filter((key) => zh[key] && placeholders(zh[key]) !== placeholders(es[key]))
    expect(wrong).toEqual([])
  })
})
