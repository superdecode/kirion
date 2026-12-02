import { describe, it, expect } from 'vitest'
import es from './es.js'
import zh from './zh.js'

// Everything built for offline work and record import must ship in both languages.
const PREFIXES = ['offline.', 'sync.', 'connection.', 'import.', 'desp.offline.', 'desp.folio.created']
const CJK = /[一-鿿]/
const placeholders = (text) => [...text.matchAll(/\{[a-zA-Z_]+\}/g)].map((m) => m[0]).sort()

const keys = Object.keys(es).filter((key) => PREFIXES.some((prefix) => key.startsWith(prefix)))

describe('offline and import texts exist in Spanish and Chinese', () => {
  it('covers a meaningful number of keys', () => {
    expect(keys.length).toBeGreaterThan(150)
  })

  it.each(keys)('%s has a Chinese text with the same placeholders', (key) => {
    expect(zh[key], `${key} missing in zh`).toBeTruthy()
    expect(CJK.test(zh[key]), `${key} has no Chinese characters`).toBe(true)
    expect(placeholders(zh[key])).toEqual(placeholders(es[key]))
  })

  it('has no Chinese-only keys without a Spanish text', () => {
    const orphans = Object.keys(zh).filter((key) => PREFIXES.some((p) => key.startsWith(p)) && !(key in es))
    expect(orphans).toEqual([])
  })
})
