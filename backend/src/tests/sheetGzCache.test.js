import { describe, it, expect } from 'vitest'
import { classifyAge, compressText, decompressToText, createGzCache, GZ_FRESH_MS, GZ_STALE_MAX_MS, GZ_LAST_RESORT_MS } from '../modules/wms/utils/sheetGzCache.js'

describe('sheetGzCache', () => {
  it('compresses and restores text exactly', async () => {
    const text = 'a,b,c\n1,2,"x,y"\n'.repeat(1000)
    const gz = await compressText(text)
    expect(gz.length).toBeLessThan(text.length / 5)
    expect(await decompressToText(gz)).toBe(text)
  })

  it('classifies entry age as fresh, stale or expired', () => {
    expect(classifyAge(0)).toBe('fresh')
    expect(classifyAge(GZ_FRESH_MS - 1)).toBe('fresh')
    expect(classifyAge(GZ_FRESH_MS)).toBe('stale')
    expect(classifyAge(GZ_STALE_MAX_MS - 1)).toBe('stale')
    expect(classifyAge(GZ_STALE_MAX_MS)).toBe('expired')
  })

  it('returns entries with their state and drops them after the last-resort window', () => {
    let clock = 1000
    const cache = createGzCache({ now: () => clock })
    cache.set('k', { gz: Buffer.from('x'), rowCount: 3 })
    expect(cache.get('k')).toMatchObject({ rowCount: 3, state: 'fresh' })
    clock += GZ_FRESH_MS + 1
    expect(cache.get('k').state).toBe('stale')
    clock += GZ_STALE_MAX_MS
    expect(cache.get('k').state).toBe('expired')
    clock += GZ_LAST_RESORT_MS
    expect(cache.get('k')).toBeNull()
  })

  it('evicts the least recently used entries when over the byte cap and keeps the new one', () => {
    let clock = 0
    const cache = createGzCache({ now: () => (clock += 1), maxBytes: 10 })
    cache.set('old', { gz: Buffer.alloc(6), rowCount: 1 })
    cache.set('new', { gz: Buffer.alloc(6), rowCount: 2 })
    expect(cache.get('old')).toBeNull()
    expect(cache.get('new')).not.toBeNull()
  })

  it('refuses a single entry larger than the cap', () => {
    const cache = createGzCache({ maxBytes: 5 })
    expect(cache.set('big', { gz: Buffer.alloc(6), rowCount: 1 })).toBe(false)
    expect(cache.size()).toBe(0)
  })
})
