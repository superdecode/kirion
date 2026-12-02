import { describe, it, expect } from 'vitest'
import { payloadSignature, changedSince } from './snapshotSignature'

describe('payloadSignature', () => {
  it('is stable for equal payloads and differs on change', () => {
    expect(payloadSignature({ a: [1, 2] })).toBe(payloadSignature({ a: [1, 2] }))
    expect(payloadSignature({ a: [1, 2] })).not.toBe(payloadSignature({ a: [1, 3] }))
  })
})

describe('changedSince', () => {
  it('writes first, skips unchanged once recorded, writes again on change', () => {
    const sigs = new Map()
    const should = changedSince(sigs, 'k')
    expect(should({ n: 1 })).toBe(true)
    should.record({ n: 1 })
    expect(should({ n: 1 })).toBe(false)
    expect(should({ n: 2 })).toBe(true)
  })

  it('does not record by itself: a failed background write is retried', () => {
    const should = changedSince(new Map(), 'k')
    expect(should({ n: 1 })).toBe(true)
    expect(should({ n: 1 })).toBe(true)
  })

  it('rewrites an unchanged payload after 5 minutes', () => {
    let clock = 0
    const should = changedSince(new Map(), 'k', () => clock)
    expect(should({ n: 1 })).toBe(true)
    should.record({ n: 1 })
    clock = 4 * 60 * 1000
    expect(should({ n: 1 })).toBe(false)
    clock = 6 * 60 * 1000
    expect(should({ n: 1 })).toBe(true)
  })
})
