import { describe, it, expect, vi } from 'vitest'
import { createPulseTracker, fetchWithPulseBaseline, isPulseBroken } from './pulseTracker'

describe('createPulseTracker', () => {
  it('asks for nothing before a first download recorded a baseline', () => {
    const tracker = createPulseTracker()
    expect(tracker.shouldRefetch({ n: 1, digest: 'a' })).toBe(false)
  })

  it('does not refetch while the pulse equals the baseline', () => {
    const tracker = createPulseTracker()
    tracker.record({ n: 1, digest: 'a' })
    expect(tracker.shouldRefetch({ n: 1, digest: 'a' })).toBe(false)
  })

  it('refetches when the count or the digest moves', () => {
    const tracker = createPulseTracker()
    tracker.record({ n: 1, digest: 'a' })
    expect(tracker.shouldRefetch({ n: 2, digest: 'a' })).toBe(true)
    expect(tracker.shouldRefetch({ n: 1, digest: 'b' })).toBe(true)
  })

  it('refetches once the periodic safety refresh is due even if nothing moved', () => {
    let t = 0
    const tracker = createPulseTracker({ backstopMs: 1000, now: () => t })
    tracker.record({ n: 1, digest: 'a' })
    t = 999
    expect(tracker.shouldRefetch({ n: 1, digest: 'a' })).toBe(false)
    t = 1000
    expect(tracker.shouldRefetch({ n: 1, digest: 'a' })).toBe(true)
  })

  it('restarts the safety timer every time a download is recorded', () => {
    let t = 0
    const tracker = createPulseTracker({ backstopMs: 1000, now: () => t })
    tracker.record({ n: 1, digest: 'a' })
    t = 900
    tracker.record({ n: 1, digest: 'a' })
    t = 1500
    expect(tracker.shouldRefetch({ n: 1, digest: 'a' })).toBe(false)
  })

  it('reset forgets the baseline', () => {
    const tracker = createPulseTracker()
    tracker.record({ n: 1, digest: 'a' })
    tracker.reset()
    expect(tracker.shouldRefetch({ n: 9, digest: 'z' })).toBe(false)
  })
})

describe('fetchWithPulseBaseline', () => {
  const setup = () => ({
    tracker: createPulseTracker(),
    order: [],
  })

  it('reads the pulse BEFORE the data, so a change in between is noticed, never lost', async () => {
    const { tracker, order } = setup()
    const fetchPulse = vi.fn(async () => { order.push('pulse'); return { n: 1, digest: 'a' } })
    const fetchData = vi.fn(async () => { order.push('data'); return ['row'] })

    const data = await fetchWithPulseBaseline({ tracker, fetchPulse, fetchData })

    expect(order).toEqual(['pulse', 'data'])
    expect(data).toEqual(['row'])
    expect(tracker.shouldRefetch({ n: 1, digest: 'a' })).toBe(false)
    expect(tracker.shouldRefetch({ n: 2, digest: 'a' })).toBe(true)
  })

  it('keeps the old baseline when the download fails', async () => {
    const { tracker } = setup()
    tracker.record({ n: 1, digest: 'old' })
    const fetchPulse = async () => ({ n: 5, digest: 'new' })
    const fetchData = async () => { throw new Error('boom') }

    await expect(fetchWithPulseBaseline({ tracker, fetchPulse, fetchData })).rejects.toThrow('boom')

    expect(tracker.shouldRefetch({ n: 1, digest: 'old' })).toBe(false)
    expect(tracker.shouldRefetch({ n: 5, digest: 'new' })).toBe(true)
  })

  it('still returns the data when the pulse cannot be read, and refetches on the next pulse', async () => {
    const { tracker } = setup()
    const fetchPulse = async () => { throw new Error('pulse down') }
    const fetchData = async () => ['row']

    expect(await fetchWithPulseBaseline({ tracker, fetchPulse, fetchData })).toEqual(['row'])
    expect(tracker.shouldRefetch({ n: 0, digest: '0' })).toBe(true)
  })

  it('does not call the pulse endpoint when probing is not allowed (offline)', async () => {
    const { tracker } = setup()
    const fetchPulse = vi.fn()
    const fetchData = vi.fn(async () => ['row'])

    await fetchWithPulseBaseline({ tracker, fetchPulse, fetchData, canProbe: () => false })

    expect(fetchPulse).not.toHaveBeenCalled()
    expect(fetchData).toHaveBeenCalledTimes(1)
  })

  it('tracks one part of a shared pulse with select', async () => {
    const { tracker } = setup()
    const fetchPulse = async () => ({ lines: { n: 1, digest: 'L' }, events: { n: 9, digest: 'E' } })
    const fetchData = async () => 'x'

    await fetchWithPulseBaseline({ tracker, fetchPulse, fetchData, select: (p) => p.lines })

    expect(tracker.shouldRefetch({ n: 1, digest: 'L' })).toBe(false)
    expect(tracker.shouldRefetch({ n: 2, digest: 'L' })).toBe(true)
  })
})

describe('isPulseBroken', () => {
  const failure = (status) => ({ response: { status } })

  it('treats a missing endpoint or a permission/server error as broken, so the screen falls back to plain refetching', () => {
    expect(isPulseBroken(failure(404))).toBe(true)
    expect(isPulseBroken(failure(403))).toBe(true)
    expect(isPulseBroken(failure(500))).toBe(true)
  })

  it('does not treat an overloaded backend or a lost connection as broken (refetching then would only add load)', () => {
    expect(isPulseBroken(failure(503))).toBe(false)
    expect(isPulseBroken(failure(502))).toBe(false)
    expect(isPulseBroken(failure(504))).toBe(false)
    expect(isPulseBroken(failure(429))).toBe(false)
    expect(isPulseBroken({ message: 'Network Error' })).toBe(false)
  })

  it('never reacts to a session that ended (401 is handled by the auth layer)', () => {
    expect(isPulseBroken(failure(401))).toBe(false)
  })
})
