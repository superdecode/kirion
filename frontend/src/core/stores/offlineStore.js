import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { setOfflineModeProbe, setManualOfflineProbe } from '../offline/cachedGet'
import { stampOwner, classifyOwnership, setPendingOwnItemsProbe } from '../offline/currentOwner'
import { resetNetworkFailures } from '../offline/connectionMonitor'
import { queueItemToLetter, pruneRejections } from '../services/offlineRejections'
import { useDeadLetterStore } from './deadLetterStore'
import { remapQueueItems, resolveRemappedIds } from '../../modules/DropScan/utils/offlineSession'
import { remapFolioQueueItems, resolveFolioItem, FOLIO_SCAN_TYPES } from '../../modules/Despacho/utils/offlineFolio'

const PERSIST_VERSION = 1

/**
 * Persist migration. v0 stored one queue-wide `queueOwner`; it is now a stamp on
 * every item. Unstamped items of an old queue take that owner (when known) and the
 * field is dropped. Dead letters moved to IndexedDB: the old list is parked in
 * `legacyDeadLetters` until deadLetterStore has persisted it.
 */
function migratePersisted(persisted, version) {
  if (!persisted || version >= PERSIST_VERSION) return persisted
  const { queueOwner, deadLetters, ...rest } = persisted
  const stamp = (items) => (items || []).map((i) => (queueOwner && !i.owner ? { ...i, owner: queueOwner } : i))
  return {
    ...rest,
    queue: stamp(rest.queue),
    moduleQueue: stamp(rest.moduleQueue),
    legacyDeadLetters: Array.isArray(deadLetters) ? deadLetters : [],
  }
}

/**
 * Offline scan queue — buffers scans when the network is down.
 * Each queued item stores enough context to replay the scan API call.
 * On reconnect, the sync loop replays them in order.
 */
export const useOfflineStore = create(
  (setRuntime, getState, store) => persist(
    (set, get) => ({
      /** @type {{ id: number, sessionId: number, codigo_guia: string, tarimaId: number|null, timestamp: string }[]} */
      queue: [],
      /** @type {'online'|'offline'} */
      status: navigator.onLine ? 'online' : 'offline',
      /** @type {'ok'|'degraded'} */
      quality: 'ok',
      manualOffline: false,
      lastConnectionIssue: null,
      /** Why the app went offline by itself (e.g. 'unstable'); only setOffline/setOnline touch it. */
      autoOfflineCause: null,
      syncing: false,
      lastSyncError: null,
      /** Dead letters persisted by the pre-IndexedDB version, waiting to be adopted by deadLetterStore. */
      legacyDeadLetters: [],

      setOnline: () => {
        resetNetworkFailures()
        set({ status: 'online', quality: 'ok', manualOffline: false, lastConnectionIssue: null, autoOfflineCause: null })
      },
      // A network drop must not turn off a manual offline chosen by the operator.
      // The first automatic cause wins until the app is back online.
      setOffline: (reason = null) => set((s) => {
        if (s.manualOffline) return {}
        const autoOfflineCause = s.status === 'offline' ? (s.autoOfflineCause ?? reason) : reason
        return { status: 'offline', quality: 'ok', lastConnectionIssue: reason, autoOfflineCause }
      }),
      // Degradation only means something while online; once offline nothing changes.
      setConnectionDegraded: (reason = null) => set((s) => (
        s.status === 'offline'
          ? {}
          : { quality: 'degraded', lastConnectionIssue: reason || 'connection_unstable' }
      )),
      clearConnectionIssue: () => set((s) => (
        s.status === 'online' ? { quality: 'ok', lastConnectionIssue: null } : {}
      )),
      enableManualOffline: (reason = null) => set({
        status: 'offline',
        quality: 'ok',
        manualOffline: true,
        lastConnectionIssue: reason || 'manual_offline',
      }),
      disableManualOffline: () => {
        resetNetworkFailures()
        set({
          status: navigator.onLine ? 'online' : 'offline',
          quality: 'ok',
          manualOffline: false,
          lastConnectionIssue: null,
          autoOfflineCause: null,
        })
      },

      enqueue: (rawSessionId, codigo_guia, rawTarimaId) => {
        // A late scan may still carry the temp ids of an already-synced session
        const { sessionId, tarimaId } = resolveRemappedIds(rawSessionId, rawTarimaId, get().sessionRemaps)
        const item = {
          id: Date.now() + Math.random(),
          kind: 'scan',
          sessionId,
          codigo_guia,
          tarimaId,
          timestamp: new Date().toISOString(),
        }
        if (get().rejectedSessions?.[sessionId]) {
          // The session create was rejected: keep the scan in dead letters, never queue it.
          get().addDeadLetter(queueItemToLetter(item, get().rejectedSessions[sessionId]))
          return item
        }
        // Ownership is per item: whoever captures it owns it, whatever else is queued.
        const stamped = stampOwner(item)
        set((s) => ({ queue: [...s.queue, stamped] }))
        return stamped
      },

      /**
       * Queues the creation of a session started offline. Item shape:
       * { id, kind:'create_session', tempSessionId, empresa_id, canal_id, operadorPayload, tarimaTempId, timestamp }
       */
      enqueueSessionCreate: (item) => {
        const stamped = stampOwner(item)
        set((s) => ({ queue: [...s.queue, stamped] }))
        return stamped
      },

      /**
       * Legacy items (persisted before items were stamped) have no owner. The first
       * sync of a user adopts them once: they are stamped with that user so they
       * never travel to anyone else afterwards.
       */
      adoptLegacyItems: (owner) => {
        if (!owner) return
        const adopt = (items) => items.map((i) => (i.owner ? i : { ...i, owner }))
        set((s) => (
          [...s.queue, ...s.moduleQueue].some((i) => !i.owner)
            ? { queue: adopt(s.queue), moduleQueue: adopt(s.moduleQueue) }
            : {}
        ))
      },

      /** Rewrites queued scans of an offline session to the real server ids. */
      remapQueuedSession: (ids) => {
        const { tempSessionId, sessionId, tarimaTempId, tarimaId } = ids
        set((s) => ({
          queue: remapQueueItems(s.queue, ids),
          sessionRemaps: { ...s.sessionRemaps, [tempSessionId]: { sessionId, tarimaTempId, tarimaId } },
        }))
      },

      /** tempSessionId -> real ids of offline sessions already created on the server */
      sessionRemaps: {},

      /** Attaches a weight (kg) to a not-yet-synced scan. Returns false if it already synced. */
      setQueuedScanPeso: (id, pesoKg) => {
        let found = false
        set((s) => ({
          queue: s.queue.map((i) => {
            if (i.id !== id) return i
            found = true
            return { ...i, peso_kg: pesoKg }
          }),
        }))
        return found
      },

      dequeue: (id) => {
        set((s) => ({ queue: s.queue.filter((i) => i.id !== id) }))
      },

      clearQueue: () => set({ queue: [], lastSyncError: null }),

      // Replay indicators do not need to rewrite the persisted queues.
      setSyncing: (v) => setRuntime({ syncing: v }),
      setSyncError: (err) => setRuntime({ lastSyncError: err }),

      /** Generic module queue — surtido/inventario/despacho offline scans */
      /** @type {{ id: number, type: string, payload: object, ts: string }[]} */
      moduleQueue: [],

      // A late Despacho scan may still carry the temp id of an already-synced folio
      enqueueModule: (item) =>
        {
          const s = get()
          const next = stampOwner(resolveFolioItem({ id: Date.now() + Math.random(), ts: new Date().toISOString(), ...item }, s.folioRemaps))
          const rejection = FOLIO_SCAN_TYPES.includes(next.type) ? s.rejectedFolios?.[next.payload?.folioId] : null
          // A rejected temp folio accepts no more scans: keep them in dead letters.
          if (rejection) {
            void get().addDeadLetter(queueItemToLetter(next, rejection))
            return
          }
          set((cur) => ({ moduleQueue: [...cur.moduleQueue, next] }))
        },

      /** Permanently dropped items live in deadLetterStore (IndexedDB), not here. */
      /** tempFolioId -> reason its queued create was rejected */
      rejectedFolios: {},
      /** tempFolioId -> number of the existing folio that blocked the create (when known) */
      rejectedFolioNumeros: {},
      /** tempSessionId -> reason its queued create_session was rejected */
      rejectedSessions: {},

      /** Resolves true when the letter is durably stored. */
      addDeadLetter: (letter) => useDeadLetterStore.getState().add(letter),
      clearDeadLetters: () => useDeadLetterStore.getState().clear(),
      /** tempId -> epoch ms the rejection was flagged (for the 14 day / 200 entry prune) */
      rejectionTimes: {},
      markFolioRejected: (tempFolioId, reason, existingFolioNumero = null) => set((s) => pruneRejections({
        ...s,
        rejectedFolios: { ...s.rejectedFolios, [tempFolioId]: reason },
        rejectedFolioNumeros: existingFolioNumero
          ? { ...s.rejectedFolioNumeros, [tempFolioId]: existingFolioNumero }
          : s.rejectedFolioNumeros,
        rejectionTimes: { ...s.rejectionTimes, [tempFolioId]: Date.now() },
      })),
      markSessionRejected: (tempSessionId, reason) => set((s) => pruneRejections({
        ...s,
        rejectedSessions: { ...s.rejectedSessions, [tempSessionId]: reason },
        rejectionTimes: { ...s.rejectionTimes, [tempSessionId]: Date.now() },
      })),

      /** tempFolioId -> { folioId, folio_numero } of offline folios already created on the server */
      folioRemaps: {},

      /** Rewrites queued Despacho scans of an offline folio to the real folio id. */
      remapQueuedFolio: ({ tempFolioId, folioId, folio_numero }) =>
        set((s) => ({
          moduleQueue: remapFolioQueueItems(s.moduleQueue, tempFolioId, folioId),
          folioRemaps: { ...s.folioRemaps, [tempFolioId]: { folioId, folio_numero: folio_numero ?? null } },
        })),

      dequeueModule: (id) =>
        set((s) => ({ moduleQueue: s.moduleQueue.filter((i) => i.id !== id) })),

      /**
       * Rewrites the ubicacion on any not-yet-synced recepcion_scan queue items
       * for this order that still carry `from`, so they sync with the corrected
       * location instead of the one that was active when they were scanned.
       * Returns how many queued items were touched.
       */
      relocateQueuedRecepcionScans: (orderId, from, to) => {
        let touched = 0
        set((s) => ({
          moduleQueue: s.moduleQueue.map((item) => {
            if (
              item.type === 'recepcion_scan' &&
              String(item.payload?.orderId) === String(orderId) &&
              String(item.payload?.ubicacion || '') === String(from || '')
            ) {
              touched += 1
              return { ...item, payload: { ...item.payload, ubicacion: to } }
            }
            return item
          }),
        }))
        return touched
      },
    }),
    {
      name: 'wms-offline-queue',
      version: PERSIST_VERSION,
      migrate: migratePersisted,
      partialize: (s) => ({ queue: s.queue, moduleQueue: s.moduleQueue, manualOffline: s.manualOffline, sessionRemaps: s.sessionRemaps, folioRemaps: s.folioRemaps, legacyDeadLetters: s.legacyDeadLetters, rejectedFolios: s.rejectedFolios, rejectedFolioNumeros: s.rejectedFolioNumeros, rejectedSessions: s.rejectedSessions, rejectionTimes: s.rejectionTimes }),
      onRehydrateStorage: () => (state) => {
        if (state?.manualOffline) {
          state.status = 'offline'
          state.quality = 'ok'
          state.lastConnectionIssue = 'manual_offline'
        }
        // Deferred: useOfflineStore is not assigned yet while a synchronous rehydrate runs.
        Promise.resolve().then(finishRehydrate)
      },
    }
  )(setRuntime, getState, store)
)

/** Post-rehydrate housekeeping: age out old rejection flags, hand legacy dead letters to IndexedDB. */
async function finishRehydrate() {
  try {
    const state = useOfflineStore.getState()
    const pruned = pruneRejections(state)
    if (JSON.stringify(pruned) !== JSON.stringify({
      rejectedFolios: state.rejectedFolios,
      rejectedFolioNumeros: state.rejectedFolioNumeros,
      rejectedSessions: state.rejectedSessions,
      rejectionTimes: state.rejectionTimes,
    })) useOfflineStore.setState(pruned)
    const legacy = state.legacyDeadLetters
    if (legacy?.length > 0) {
      // Cleared from localStorage only once the IndexedDB copy is written.
      const stored = await useDeadLetterStore.getState().adopt(legacy)
      if (stored) useOfflineStore.setState({ legacyDeadLetters: [] })
    }
  } catch (err) {
    console.error('offline store housekeeping failed', err?.message || err)
  }
}

// While offline, cachedGet serves stored snapshots first (see cachedGet.js).
setManualOfflineProbe(() => useOfflineStore.getState().manualOffline)

// authStore asks this before clearing snapshots on a 401: queued work of the owner keeps them.
setPendingOwnItemsProbe((owner) => {
  const { queue, moduleQueue } = useOfflineStore.getState()
  return [...queue, ...moduleQueue].some((i) => classifyOwnership(i, owner) !== 'foreign')
})

setOfflineModeProbe(() => {
  const s = useOfflineStore.getState()
  return s.manualOffline || s.status === 'offline'
})
