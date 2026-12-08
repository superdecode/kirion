import { describe, expect, it } from 'vitest'
import { applyLocalValidationsToLines, buildVariantIndex, createVariantIndexCache } from './scanIndexing'

const L = (id, code, estado = 'pendiente') => ({ id, custom_box_barcode: code, estado_validacion: estado })

describe('applyLocalValidationsToLines', () => {
  it('returns the same array when there are no local scans', () => {
    const lines = [L('a', 'CAJA-1')]
    expect(applyLocalValidationsToLines(lines, [])).toBe(lines)
  })

  it('validates one line per local scan and consumes each scan once', () => {
    const lines = [L('a', 'CAJA-1'), L('b', 'CAJA-1'), L('c', 'OTRA')]
    const out = applyLocalValidationsToLines(lines, [{ code: 'caja-1', scannedAt: 't1', scannedBy: 'x' }])
    expect(out.map((l) => l.estado_validacion)).toEqual(['validada', 'pendiente', 'pendiente'])
    expect(out[0].validated_at).toBe('t1')
  })

  it('leaves already validated lines untouched', () => {
    const lines = [L('a', 'CAJA-1', 'validada'), L('b', 'CAJA-1')]
    const out = applyLocalValidationsToLines(lines, [{ code: 'CAJA-1', scannedAt: 't' }])
    expect(out[0]).toBe(lines[0])
    expect(out[1].estado_validacion).toBe('validada')
  })

  it('matches scans in the order they were given', () => {
    const lines = [L('a', 'X-1')]
    const out = applyLocalValidationsToLines(lines, [
      { code: 'X-1', scannedAt: 'first' }, { code: 'X-1', scannedAt: 'second' },
    ])
    expect(out[0].validated_at).toBe('first')
  })
})

describe('variant index cache', () => {
  it('reuses the index while barcodes are unchanged and rebuilds when they change', () => {
    const get = createVariantIndexCache()
    const first = get([L('a', 'CAJA-1')])
    expect(get([L('a', 'CAJA-1', 'validada')])).toBe(first)
    expect(get([L('a', 'CAJA-2')])).not.toBe(first)
  })

  it('indexes positions by variant', () => {
    const index = buildVariantIndex([L('a', 'CAJA-1'), L('b', 'CAJA-1')])
    expect(index.get(index.keys().next().value)).toEqual([0, 1])
  })
})
