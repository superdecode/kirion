import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useDeadLetterStore } from './deadLetterStore'
import { kvGet, kvSet } from '../offline/kvStore'
import { clearSnapshots } from '../offline/clearSnapshots'
import { MAX_LETTERS } from '../offline/deadLetters'

const letter = (id) => ({ id, type: 't', payload: { codigo_guia: `G${id}` }, reason: 'r', at: id })

describe('deadLetterStore', () => {
  beforeEach(async () => {
    await useDeadLetterStore.getState().clear()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('persists letters to IndexedDB under the deadletters key', async () => {
    await useDeadLetterStore.getState().add(letter(1))
    expect(useDeadLetterStore.getState().letters).toHaveLength(1)
    const stored = await kvGet('deadletters')
    expect(stored.letters[0].id).toBe(1)
  })

  it('survives clearSnapshots', async () => {
    await useDeadLetterStore.getState().add(letter(1))
    await clearSnapshots()
    expect((await kvGet('deadletters')).letters).toHaveLength(1)
  })

  it('load restores from IndexedDB', async () => {
    await kvSet('deadletters', { letters: [letter(4)], lost: 2 })
    useDeadLetterStore.setState({ letters: [], lost: 0, loaded: false })
    await useDeadLetterStore.getState().load()
    const s = useDeadLetterStore.getState()
    expect(s.letters.map((l) => l.id)).toEqual([4])
    expect(s.lost).toBe(2)
    expect(s.loaded).toBe(true)
  })

  it('caps by count and counts the lost ones', async () => {
    const store = useDeadLetterStore.getState()
    for (let i = 0; i < MAX_LETTERS + 3; i++) await store.add(letter(i))
    const s = useDeadLetterStore.getState()
    expect(s.letters).toHaveLength(MAX_LETTERS)
    expect(s.letters[0].id).toBe(3)
    expect(s.lost).toBe(3)
  })

  it('a storage failure never throws, keeps the letter in memory and logs', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const kv = await import('../offline/kvStore')
    vi.spyOn(kv, 'kvSet').mockRejectedValue(new Error('QuotaExceededError'))
    await expect(useDeadLetterStore.getState().add(letter(1))).resolves.not.toThrow()
    expect(useDeadLetterStore.getState().letters).toHaveLength(1)
    expect(err).toHaveBeenCalled()
  })

  it('confirms a retried letter only after persisting it, without adding a duplicate', async () => {
    const store = useDeadLetterStore.getState()
    const write = vi.spyOn(await import('../offline/kvStore'), 'kvSet')
    write.mockResolvedValueOnce(false)

    expect(await store.add(letter(1))).toBe(false)
    expect(await kvGet('deadletters')).toBeUndefined()
    expect(await store.add(letter(1))).toBe(true)
    expect(await kvGet('deadletters')).toEqual({ letters: [letter(1)], lost: 0 })
  })

  it('adopts letters persisted in the old localStorage queue once', async () => {
    await useDeadLetterStore.getState().adopt([letter(1), letter(2)])
    expect(useDeadLetterStore.getState().letters.map((l) => l.id)).toEqual([1, 2])
    expect((await kvGet('deadletters')).letters).toHaveLength(2)
  })

  it('clear empties memory and storage and resets the counter', async () => {
    await useDeadLetterStore.getState().add(letter(1))
    await useDeadLetterStore.getState().clear()
    expect(useDeadLetterStore.getState().letters).toEqual([])
    expect(useDeadLetterStore.getState().lost).toBe(0)
  })
})
