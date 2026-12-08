import { describe, expect, it } from 'vitest'
import { createTtlCache } from '../shared/middleware/authCache.js'

describe('createTtlCache', () => {
  it('returns a cached value until the ttl expires', () => {
    let t = 0
    const c = createTtlCache({ ttlMs: 100, now: () => t })
    c.set('a', 1)
    t = 99
    expect(c.get('a')).toBe(1)
    t = 101
    expect(c.get('a')).toBeUndefined()
  })

  it('deletes entries explicitly', () => {
    const c = createTtlCache({ ttlMs: 100 })
    c.set('a', 1)
    c.delete('a')
    expect(c.get('a')).toBeUndefined()
  })

  it('evicts the oldest entry when full', () => {
    const c = createTtlCache({ ttlMs: 1000, maxEntries: 2 })
    c.set('a', 1)
    c.set('b', 2)
    c.set('c', 3)
    expect(c.get('a')).toBeUndefined()
    expect(c.get('c')).toBe(3)
  })

  it('caches falsy-but-defined values distinctly from a miss', () => {
    const c = createTtlCache({ ttlMs: 100 })
    c.set('a', null)
    expect(c.get('a')).toBeNull()
  })
})
