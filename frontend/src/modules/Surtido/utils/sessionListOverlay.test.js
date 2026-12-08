import { describe, expect, it } from 'vitest'
import { overlayLocalProgress } from './sessionListOverlay'

const rec = (obc, scanned, expected, status = 'open') => ({ id: obc, outbound_order_no: obc, total_scanned: scanned, total_expected: expected, status })

describe('overlayLocalProgress', () => {
  it('returns the records untouched when inactive', () => {
    const records = [rec('A', 1, 5)]
    expect(overlayLocalProgress(records, { A: { scanned: 4, expected: 5 } }, { active: false })).toBe(records)
  })

  it('raises the scanned count with local progress', () => {
    const [a] = overlayLocalProgress([rec('A', 1, 5)], { A: { scanned: 4, expected: 5 } }, { active: true })
    expect(a.total_scanned).toBe(4)
    expect(a.status).toBe('open')
  })

  it('never lowers the server count', () => {
    const [a] = overlayLocalProgress([rec('A', 4, 5)], { A: { scanned: 2, expected: 5 } }, { active: true })
    expect(a.total_scanned).toBe(4)
  })

  it('marks an order complete once local scans reach the expected total', () => {
    const [a] = overlayLocalProgress([rec('A', 1, 5)], { A: { scanned: 5, expected: 5 } }, { active: true })
    expect(a.status).toBe('complete')
  })

  it('adds orders that only exist locally, except the excluded one', () => {
    const out = overlayLocalProgress([], { B: { scanned: 2, expected: 3 }, C: { scanned: 1, expected: 1 } }, { active: true, exclude: 'C' })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ outbound_order_no: 'B', total_scanned: 2, status: 'open' })
  })
})
