import { describe, expect, it } from 'vitest'
import { pickScanLine } from './scanLineSelection'

const line = (id, estado = 'pendiente') => ({ id, estado_validacion: estado })

describe('pickScanLine', () => {
  it('picks the first pending line', () => {
    const r = pickScanLine([line('a', 'validada'), line('b')], new Set())
    expect(r.pending.id).toBe('b')
    expect(r.isDuplicate).toBe(false)
  })

  it('flags a duplicate when every matching line is validated', () => {
    const r = pickScanLine([line('a', 'validada')], new Set())
    expect(r.pending).toBeNull()
    expect(r.matched.id).toBe('a')
    expect(r.isDuplicate).toBe(true)
  })

  it('treats a line claimed by an in-flight scan as already consumed', () => {
    const r = pickScanLine([line('a')], new Set(['a']))
    expect(r.pending).toBeNull()
    expect(r.isDuplicate).toBe(true)
  })

  it('moves to the next pending line when the first is claimed', () => {
    const r = pickScanLine([line('a'), line('b')], new Set(['a']))
    expect(r.pending.id).toBe('b')
  })

  it('is not a duplicate when nothing matches', () => {
    const r = pickScanLine([], new Set())
    expect(r).toEqual({ pending: null, matched: null, isDuplicate: false })
  })
})
