import { describe, it, expect, vi } from 'vitest'
import { keepOnScreenWhenOffline } from './offlineQueryGuard'

const fakeQc = (data) => ({ getQueryData: vi.fn(() => data) })

describe('keepOnScreenWhenOffline', () => {
  it('returns on-screen data without fetching while offline', async () => {
    const fetcher = vi.fn()
    const qc = fakeQc({ scans: [1, 2, 3] })
    await expect(keepOnScreenWhenOffline(qc, ['k'], () => true, fetcher)).resolves.toEqual({ scans: [1, 2, 3] })
    expect(fetcher).not.toHaveBeenCalled()
    expect(qc.getQueryData).toHaveBeenCalledWith(['k'])
  })

  it('uses the snapshot path when offline and the query has no data', async () => {
    const fetcher = vi.fn().mockResolvedValue({ scans: [1] })
    await expect(keepOnScreenWhenOffline(fakeQc(undefined), ['k'], () => true, fetcher)).resolves.toEqual({ scans: [1] })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('always fetches while online', async () => {
    const fetcher = vi.fn().mockResolvedValue('fresh')
    const qc = fakeQc('old')
    await expect(keepOnScreenWhenOffline(qc, ['k'], () => false, fetcher)).resolves.toBe('fresh')
    expect(qc.getQueryData).not.toHaveBeenCalled()
  })
})
