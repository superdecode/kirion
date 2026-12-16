import { describe, it, expect } from 'vitest'
import { validateWavesPayload } from '../modules/wms/utils/pickWavePayload.js'

const wave = (obc) => ({ destination: 'MXRC03', orders: [{ obc, boxes: ['B1'] }] })

describe('validateWavesPayload', () => {
  it('accepts well formed waves', () => {
    expect(validateWavesPayload({ waves: [wave('A'), wave('B')] }).ok).toBe(true)
  })
  it('rejects empty input, orders without boxes and repeated orders', () => {
    expect(validateWavesPayload({ waves: [] }).ok).toBe(false)
    expect(validateWavesPayload({ waves: [{ destination: 'X', orders: [{ obc: 'A', boxes: [] }] }] }).ok).toBe(false)
    expect(validateWavesPayload({ waves: [wave('A'), wave('A')] }).ok).toBe(false)
  })
})
