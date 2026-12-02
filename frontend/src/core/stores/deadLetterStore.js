import { create } from 'zustand'
import { kvGet, kvSet, kvDel } from '../offline/kvStore'
import { DEAD_LETTER_KEY, capLetters } from '../offline/deadLetters'

/**
 * Items the server rejected for good. They used to live in the 'wms-offline-queue'
 * localStorage key; they are kept in IndexedDB (key 'deadletters', outside the
 * snap: prefix so clearSnapshots keeps them). The in-memory list is always
 * updated first and synchronously, so a storage failure never loses the letter
 * for this session and never breaks enqueue or sync.
 */
let writeChain = Promise.resolve()

/** Serialized best-effort persist of the current state; resolves false (never throws) on failure. */
function persist(get) {
  const write = writeChain.then(async () => {
    const { letters, lost } = get()
    try {
      await kvSet(DEAD_LETTER_KEY, { letters, lost })
      return true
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
    const next = capLetters([...get().letters, letter])
    set((s) => ({ letters: next.letters, lost: s.lost + next.dropped }))
    return persist(get)
  },

  /** Takes the letters that were persisted in the old localStorage queue. */
  adopt: (legacy) => {
    if (!Array.isArray(legacy) || legacy.length === 0) return Promise.resolve(true)
    const next = capLetters([...legacy, ...get().letters])
    set((s) => ({ letters: next.letters, lost: s.lost + next.dropped }))
    return persist(get)
  },

  /** Restores the stored list once, merging anything added before the read finished. */
  load: async () => {
    if (get().loaded) return
    try {
      const stored = await kvGet(DEAD_LETTER_KEY)
      const base = Array.isArray(stored?.letters) ? stored.letters : []
      const known = new Set(base.map((l) => l.id))
      const merged = capLetters([...base, ...get().letters.filter((l) => !known.has(l.id))])
      set((s) => ({
        letters: merged.letters,
        lost: (stored?.lost || 0) + s.lost + merged.dropped,
        loaded: true,
      }))
    } catch (err) {
      console.error('dead letters: could not load', err?.message || err)
      set({ loaded: true })
    }
  },

  clear: async () => {
    set({ letters: [], lost: 0 })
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
