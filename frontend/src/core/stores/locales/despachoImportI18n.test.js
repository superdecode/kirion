import { describe, it, expect } from 'vitest'
import es from './es.js'
import zh from './zh.js'

const PREFIX = 'import.despacho.'
const CJK = /[一-鿿]/
const placeholders = (text) => [...text.matchAll(/\{[a-zA-Z_]+\}/g)].map((m) => m[0]).sort()
const keys = Object.keys(es).filter((key) => key.startsWith(PREFIX))

describe('import.despacho texts', () => {
  it('has the expected texts', () => {
    expect(keys.length).toBeGreaterThan(40)
  })

  it.each(keys)('%s exists in es and zh with Chinese characters and equal placeholders', (key) => {
    expect(es[key], `${key} missing in es`).toBeTruthy()
    expect(zh[key], `${key} missing in zh`).toBeTruthy()
    expect(CJK.test(zh[key]), `${key} has no Chinese characters`).toBe(true)
    expect(placeholders(zh[key])).toEqual(placeholders(es[key]))
  })

  it('has no zh-only keys', () => {
    expect(Object.keys(zh).filter((k) => k.startsWith(PREFIX) && !(k in es))).toEqual([])
  })

  it('has no em-dashes', () => {
    for (const key of keys) {
      expect(es[key]).not.toContain('—')
      expect(zh[key]).not.toContain('—')
    }
  })
})
