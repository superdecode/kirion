import { create } from 'zustand'
import { isPersistentStorage, kvGet, kvSet, kvDel } from '../offline/kvStore'
import { DEAD_LETTER_KEY, capLetters } from '../offline/deadLetters'

/**
 * Items the server rejected for good. They used to live in the 'wms-offline-queue'
 * localStorage key; they are kept in IndexedDB (key 'deadletters', outside the
 * snap: prefix so clearSnapshots keeps them). The in-memory list is always
 * updated first and synchronously, so a storage failure never loses the letter
 * for this session and never breaks enqueue or sync.
 */
let writeChain = Promise.resolve()
let loading = null
const sameLetter = (a, b) => a.id === b.id && a.type === b.type

/** Serialized best-effort persist of the current state; resolves false (never throws) on failure. */
function persist(get, letter) {
  const write = writeChain.then(async () => {
    try {
      if (!await get().load()) return false
      const { letters, lost } = get()
      const stored = await kvSet(DEAD_LETTER_KEY, { letters, lost }, { requirePersistence: true })
      return stored === true && (!letter || letters.some((entry) => sameLetter(entry, letter)))
    } catch (err) {
      console.error('dead letters: could not persist', err?.message || err)
      return false
    }
  })
  writeChain = write
  return write
}

export const useDeadLetterStore = create((set, get) => ({
  /** @type {{ id: unknown, type: string, payload: object, reason: string, at: number }[]} oldest first */
  letters: [],
  /** Letters dropped by the count/size caps since the list was last cleared. */
  lost: 0,
  loaded: false,

  /** Appends a letter. Memory is updated synchronously; resolves when persisted (or failed). */
  add: (letter) => {
    const letters = get().letters
    const next = capLetters([
      ...letters.filter((entry) => !sameLetter(entry, letter)),
      letter,
    ])
    set((s) => ({ letters: next.letters, lost: s.lost + next.dropped }))
    return persist(get, letter)
  },

  /** Takes the letters that were persisted in the old localStorage queue. */
  adopt: (legacy) => {
    if (!Array.isArray(legacy) || legacy.length === 0) return Promise.resolve(true)
    const current = get().letters
    const next = capLetters([...legacy.filter((letter) => !current.some((entry) => sameLetter(entry, letter))), ...current])
    set((s) => ({ letters: next.letters, lost: s.lost + next.dropped }))
    return persist(get)
  },

  /** Restores the stored list once, merging anything added before the read finished. */
  load: () => {
    if (get().loaded) return Promise.resolve(true)
    if (loading) return loading
    loading = (async () => {
      try {
        if (!await isPersistentStorage()) return false
        const stored = await kvGet(DEAD_LETTER_KEY)
        if (get().loaded) return true
        const base = Array.isArray(stored?.letters) ? stored.letters : []
        const current = get().letters
        const merged = capLetters([...base.filter((letter) => !current.some((entry) => sameLetter(entry, letter))), ...current])
        set({ letters: merged.letters, lost: (stored?.lost || 0) + get().lost + merged.dropped, loaded: true })
        return true
      } catch (err) {
        console.error('dead letters: could not load', err?.message || err)
        return false
      }
    })().finally(() => { loading = null })
    return loading
  },

  clear: async () => {
    set({ letters: [], lost: 0, loaded: true })
    writeChain = writeChain.then(async () => {
      try {
        await kvDel(DEAD_LETTER_KEY)
      } catch (err) {
        console.error('dead letters: could not clear', err?.message || err)
      }
    })
    await writeChain
  },
}))
