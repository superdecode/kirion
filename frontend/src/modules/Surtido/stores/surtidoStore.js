import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { stampOwner } from '../../../core/offline/currentOwner'

export const useSurtidoStore = create(
  persist(
    (set, get) => ({
      activeOBC: null,
      sessionId: null,
      bdCodes: [],          // serialized array — rebuilt as Set on use
      obcTotals: {},        // { [obc]: { expected, scanned } }
      history: [],          // [{ code, result, ts, obc }]
      pendingSync: [],
      orderProgress: {},    // { [obc]: { scanned, expected } } local progress not yet on the server
      sessionRemaps: {},
      lastSyncAt: null,

      setActiveOBC: (obc, sessionId, bdCodes, obcTotals) => set({
        activeOBC: obc,
        sessionId,
        bdCodes: Array.isArray(bdCodes) ? bdCodes : [...(bdCodes || [])],
        obcTotals: obcTotals || {},
        history: [],
      }),

      clearSession: () => set({
        activeOBC: null,
        sessionId: null,
        bdCodes: [],
        obcTotals: {},
        history: [],
      }),

      addHistoryEntry: (entry) => set(s => ({
        history: [{ ...entry, ts: Date.now() }, ...s.history].slice(0, 200),
      })),

      incrementScanned: (obc) => set(s => ({
        obcTotals: {
          ...s.obcTotals,
          [obc]: {
            ...s.obcTotals[obc],
            scanned: ((s.obcTotals[obc]?.scanned) || 0) + 1,
          },
        },
      })),

      // Stamped with the capturing user so another user never replays it (see surtidoSync).
      enqueueSync: (event) => set(s => ({
        pendingSync: s.pendingSync.some((queued) => queued.key === event.key)
          ? s.pendingSync
          : [...s.pendingSync, stampOwner(event)],
      })),

      markSynced: (keys) => set(s => ({
        pendingSync: s.pendingSync.filter(e => !keys.includes(e.key)),
        lastSyncAt: new Date().toISOString(),
      })),

      setOrderProgress: (obc, progress) => set(s => {
        const current = s.orderProgress[obc]
        if (current && current.scanned === progress.scanned && current.expected === progress.expected) return s
        return { orderProgress: { ...s.orderProgress, [obc]: progress } }
      }),

      clearOrderProgress: () => set({ orderProgress: {} }),

      getBdCodesSet: () => new Set(get().bdCodes),
    }),
    { name: 'kirion-surtido' }
  )
)
