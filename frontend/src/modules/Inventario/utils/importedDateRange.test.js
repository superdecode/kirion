import { describe, it, expect } from 'vitest'
import { dateRangeForImportedFilter } from './importedDateRange'

const defaults = { from: '2026-11-01', to: '2026-12-01', preset: '30' }

describe('dateRangeForImportedFilter', () => {
  it('clears the range when the filter is switched on, so older imports show', () => {
    expect(dateRangeForImportedFilter(true, defaults)).toEqual({ from: '', to: '', preset: '' })
  })

  it('restores the default range when switched off', () => {
    const range = dateRangeForImportedFilter(false, defaults)
    expect(range).toEqual(defaults)
    expect(range).not.toBe(defaults)
  })

  it('restores the previous range instead of the default when one was saved', () => {
    const previous = { from: '2026-12-01', to: '2026-12-01', preset: '0' }
    const range = dateRangeForImportedFilter(false, defaults, previous)
    expect(range).toEqual(previous)
    expect(range).not.toBe(previous)
  })

  it('ignores the previous range when the filter is switched on', () => {
    const previous = { from: '2026-12-01', to: '2026-12-01', preset: '0' }
    expect(dateRangeForImportedFilter(true, defaults, previous)).toEqual({ from: '', to: '', preset: '' })
  })
})
