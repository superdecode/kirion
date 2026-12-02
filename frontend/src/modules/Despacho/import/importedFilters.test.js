import { describe, it, expect } from 'vitest'
import { rangeForImported } from './importedFilters'

const state = { dateFrom: '2026-11-01', dateTo: '2026-12-01' }

describe('rangeForImported', () => {
  it('clears the date range when turned on and remembers the previous one', () => {
    const next = rangeForImported(true, state, null)
    expect(next.state).toEqual({ dateFrom: '', dateTo: '' })
    expect(next.previous).toEqual(state)
  })

  it('keeps the first remembered range if turned on twice', () => {
    const on = rangeForImported(true, state, null)
    expect(rangeForImported(true, on.state, on.previous).previous).toEqual(state)
  })

  it('restores the previous range when turned off', () => {
    const on = rangeForImported(true, state, null)
    const off = rangeForImported(false, on.state, on.previous)
    expect(off.state).toEqual(state)
    expect(off.previous).toBeNull()
  })

  it('leaves the range alone when turned off without a saved one', () => {
    const off = rangeForImported(false, state, null)
    expect(off.state).toEqual(state)
    expect(off.previous).toBeNull()
  })

  it('does not mutate its inputs', () => {
    const input = Object.freeze({ ...state })
    expect(() => rangeForImported(true, input, null)).not.toThrow()
    expect(input).toEqual(state)
  })
})
