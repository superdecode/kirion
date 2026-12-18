import { describe, it, expect } from 'vitest'
import { codeKeys, displayCode, hasKey, keySet } from './boxCodes'

describe('boxCodes', () => {
  it('extracts the id of a JSON label', () => {
    expect(displayCode('{"id":"60470130/21","t":"inb"}')).toBe('60470130/21')
    expect(displayCode('{broken')).toBe('{broken')
    expect(displayCode('ABC-1')).toBe('ABC-1')
  })
  it('matches the same box across slash and dash spellings and JSON labels', () => {
    const scanned = keySet(['{"id":"60470130/21","reference_id":"60470130/21"}', '49034669-18'])
    expect(hasKey(scanned, '60470130/21')).toBe(true)
    expect(hasKey(scanned, '60470130-21')).toBe(true)
    expect(hasKey(scanned, '49034669/18')).toBe(true)
    expect(hasKey(scanned, '49034669/19')).toBe(false)
  })
  it('returns no keys for empty codes', () => {
    expect(codeKeys('')).toEqual([])
    expect(codeKeys(null)).toEqual([])
  })
})
