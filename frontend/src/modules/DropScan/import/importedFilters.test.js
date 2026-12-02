import { describe, it, expect } from 'vitest'
import { filtersForImported } from './importedFilters'

const current = { estados: ['FINALIZADA'], fecha_inicio: '2026-11-01', fecha_fin: '2026-12-01' }
const state = { filters: current, preset: '30', rolling: true }

describe('filtersForImported', () => {
  it('clears the date range when turned on and remembers the previous one', () => {
    const next = filtersForImported(true, state, null)
    expect(next.state.filters).toEqual({ estados: ['FINALIZADA'], fecha_inicio: '', fecha_fin: '' })
    expect(next.state.preset).toBe('')
    expect(next.state.rolling).toBe(false)
    expect(next.previous).toEqual(state)
  })

  it('restores the previous range when turned off', () => {
    const on = filtersForImported(true, state, null)
    const off = filtersForImported(false, on.state, on.previous)
    expect(off.state).toEqual(state)
    expect(off.previous).toBeNull()
  })

  it('keeps empresa, canal and estado chosen while on, restoring only dates, preset and rolling', () => {
    const on = filtersForImported(true, state, null)
    const edited = { ...on.state, filters: { ...on.state.filters, empresa_id: '7', canal_id: '3', estados: ['EN_PROCESO'] } }
    const off = filtersForImported(false, edited, on.previous)
    expect(off.state.filters).toEqual({
      estados: ['EN_PROCESO'], empresa_id: '7', canal_id: '3', fecha_inicio: '2026-11-01', fecha_fin: '2026-12-01',
    })
    expect(off.state.preset).toBe('30')
    expect(off.state.rolling).toBe(true)
    expect(off.previous).toBeNull()
  })

  it('turned off without memory keeps the current filters', () => {
    const off = filtersForImported(false, state, null)
    expect(off.state).toEqual(state)
  })

  it('does not mutate its inputs', () => {
    const frozen = Object.freeze({ ...state, filters: Object.freeze({ ...current }) })
    expect(() => filtersForImported(true, frozen, null)).not.toThrow()
  })

  it('keeps the first remembered range if turned on twice', () => {
    const on = filtersForImported(true, state, null)
    const again = filtersForImported(true, on.state, on.previous)
    expect(again.previous).toEqual(state)
  })
})
