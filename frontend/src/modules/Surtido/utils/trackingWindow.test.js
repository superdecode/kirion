import { describe, it, expect } from 'vitest'
import { trackingDaysFor, TRACKING_DAYS_MIN, TRACKING_DAYS_MAX } from './trackingWindow'

const now = new Date(2026, 11, 7, 15, 0, 0) // 2026-12-07 local

describe('trackingDaysFor', () => {
  it('is undefined (full list) without a usable date', () => {
    for (const v of [undefined, null, '', 'hoy', '07/12/2026']) expect(trackingDaysFor(v, now)).toBeUndefined()
  })
  it('covers the start date plus the safety buffer, rounded up to 30-day steps', () => {
    expect(trackingDaysFor('2026-11-14', now)).toBe(60) // 23 + 21 = 44 -> 60
    expect(trackingDaysFor('2026-11-14', now)).toBe(trackingDaysFor('2026-11-13', now)) // one day does not change the query
    expect(trackingDaysFor('2026-10-20', now)).toBe(90) // 48 + 21 = 69 -> 90
  })
  it('never goes below the minimum, also for future start dates', () => {
    expect(trackingDaysFor('2026-12-07', now)).toBe(TRACKING_DAYS_MIN)
    expect(trackingDaysFor('2027-03-01', now)).toBe(TRACKING_DAYS_MIN)
  })
  it('caps very old dates', () => {
    expect(trackingDaysFor('2000-01-01', now)).toBe(TRACKING_DAYS_MAX)
  })
})
