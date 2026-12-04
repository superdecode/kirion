import api from './api'
import { useOfflineStore } from '../stores/offlineStore'
import { getCurrentOwner, splitByOwner, isReplayableBy } from '../offline/currentOwner'
import { addScanEvent } from '../../modules/Surtido/services/surtidoService'
import { saveInventorySession } from '../../modules/Inventario/services/inventarioService'
import { addOrderScan, addFolioScan, createFolioRemote, folioSnapshotKey } from '../../modules/Despacho/services/despachoService'
import { FOLIO_SCAN_TYPES, isOfflineFolioId, resolveFolioItem } from '../../modules/Despacho/utils/offlineFolio'
import { scanCode, relocateScanEvents } from '../../modules/Recepcion/services/recepcionService'
import { commitPickBatch } from '../../modules/Surtido/services/surtidoService'
import { startSession, updateGuiaPeso } from '../../modules/DropScan/services/dropscanService'
import { isOfflineSessionId } from '../../modules/DropScan/utils/offlineSession'
import { kvDel } from '../offline/kvStore'
import { tr } from '../utils/tr'
import { queueItemToLetter, discardSummary } from './offlineRejections'

let syncInProgress = false
// Both sync loops run in parallel (ConnectionBanner): `syncing` stays true until the last one ends.
let activeSyncs = 0

function beginSync(store) {
  activeSyncs += 1
  store.setSyncing(true)
}

function endSync(store) {
  activeSyncs = Math.max(0, activeSyncs - 1)
  if (activeSyncs === 0) store.setSyncing(false)
}

// Resolved when used so a language change applies immediately.
const foreignQueueError = () => tr('sync.foreignOwner')

/**
 * Ownership is per item (stamped at enqueue). Only the current user's items are
 * replayed; items of someone else stay untouched in the queue and visible in the
 * pending screen. Items without a stamp are legacy data persisted before the
 * stamp existed: the first sync of a user adopts them once (they are stamped with
 * that user here) and replays them.
 * @returns {{ owner: object | null, foreignCount: number }}
 */
function prepareOwnership(store) {
  const owner = getCurrentOwner()
  store.adoptLegacyItems(owner)
  const state = useOfflineStore.getState()
  const foreignCount = splitByOwner([...state.queue, ...state.moduleQueue], owner).foreign.length
  return { owner, foreignCount }
}

const isCreateSession = (item) => item.kind === 'create_session'

// 4xx (except 401/429) means the server rejected the request for good.
const isPermanentRejection = (status) => status >= 400 && status < 500 && status !== 401 && status !== 429

/** Moves a dropped DropScan queue item into deadLetters, then removes it from the live queue. */
function discardQueueItem(store, item, reason) {
  store.addDeadLetter(queueItemToLetter(item, reason))
  store.dequeue(item.id)
}

/** Moves a dropped module queue item into deadLetters, then removes it from the live queue. */
function discardModuleItem(store, item, reason) {
  store.addDeadLetter(queueItemToLetter(item, reason))
  store.dequeueModule(item.id)
}

/** Sets the banner error: the summary of discarded items plus any named errors. */
function publishSyncError(store, errors, discarded) {
  const parts = discarded > 0 ? [discardSummary(discarded), ...errors] : errors
  if (parts.length > 0) store.setSyncError(parts.join('; '))
}

function emitSessionRejected(detail) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('dropscan:session-rejected', { detail }))
}

function emitSessionRemap(detail) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('dropscan:session-remap', { detail }))
}

/**
 * Creates the sessions that were started offline, rewriting their queued scans
 * to the real ids. Returns the temp ids whose creation was rejected (with the
 * reason), or `stop` when a transient failure means the whole sync must wait.
 */
async function syncSessionCreates(store, items, errors, counters) {
  const rejected = new Map()
  for (const item of items) {
    try {
      const data = await startSession(item.empresa_id, item.canal_id, item.operadorPayload || {})
      const sesion = data?.sesion
      const tarima = data?.tarima_actual || null
      if (sesion?.id == null) throw new Error(tr('sync.sessionNoResponse'))
      store.dequeue(item.id)
      store.remapQueuedSession({
        tempSessionId: item.tempSessionId,
        tarimaTempId: item.tarimaTempId,
        sessionId: sesion.id,
        tarimaId: tarima?.id ?? null,
      })
      emitSessionRemap({ tempSessionId: item.tempSessionId, sesion, tarima })
    } catch (err) {
      const status = err.response?.status
      const msg = err.response?.data?.error || err.message
      if (isPermanentRejection(status)) {
        rejected.set(item.tempSessionId, msg)
        store.markSessionRejected(item.tempSessionId, msg)
        discardQueueItem(store, item, msg)
        counters.discarded++
        emitSessionRejected({ tempSessionId: item.tempSessionId, reason: msg })
        continue
      }
      errors.push(tr('sync.sessionError', { msg }))
      return { rejected, stop: true }
    }
  }
  return { rejected, stop: false }
}

// queueId → real guia id, for scans that synced while the operator was still
// typing the weight captured offline (the queued item is gone by then, so the
// weight has to go through PATCH /peso against the real id instead).
const syncedScanGuiaIds = new Map()
export const getSyncedScanGuiaId = (queueId) => syncedScanGuiaIds.get(queueId) ?? null

/**
 * Called once a queued scan landed server-side. If a weight was attached to the
 * queued item after this POST was already sent (snapshot without peso_kg), it
 * is not lost: it goes to the persistent peso queue against the real guia id.
 */
function onQueuedScanLanded(store, item, guiaId) {
  if (guiaId == null) return
  syncedScanGuiaIds.set(item.id, guiaId)
  const current = useOfflineStore.getState().queue.find((i) => i.id === item.id)
  if (item.peso_kg == null && current?.peso_kg != null) {
    store.enqueueModule({
      type: 'dropscan_peso_update',
      payload: { sessionId: item.sessionId, guiaId, pesoKg: current.peso_kg },
    })
  }
}

/**
 * Replays all queued offline scans in FIFO order.
 * Called automatically when the browser comes back online.
 * Returns { synced: number, failed: number, skipped: number, errors: string[] }
 *
 * Sessions started offline (`create_session` items) are created first, then
 * their scans are rewritten to the real session/tarima ids and replayed.
 *
 * Session-level errors (404, 400 "No hay tarima activa") skip the item
 * instead of blocking the entire queue — a dead session shouldn't prevent
 * other sessions' scans from syncing.
 */
export async function syncOfflineQueue() {
  const store = useOfflineStore.getState()
  if (syncInProgress || store.queue.length === 0) return { synced: 0, failed: 0, skipped: 0, errors: [] }
  const { owner, foreignCount } = prepareOwnership(store)
  if (!useOfflineStore.getState().queue.some((i) => isReplayableBy(i, owner))) {
    if (foreignCount > 0) store.setSyncError(foreignQueueError())
    return { synced: 0, failed: 0, skipped: foreignCount, errors: foreignCount > 0 ? [foreignQueueError()] : [] }
  }

  syncInProgress = true
  beginSync(store)
  store.setSyncError(null)

  let synced = 0
  let failed = 0
  let skipped = 0
  const errors = []
  const deadSessions = new Set()
  // Sessions with an item that failed for good: later items stay queued, in order.
  const blockedSessions = new Set()
  const counters = { discarded: 0 }

  try {
    const snapshot = useOfflineStore.getState().queue.filter((i) => isReplayableBy(i, owner))
    const { rejected, stop } = await syncSessionCreates(store, snapshot.filter(isCreateSession), errors, counters)
    if (stop) {
      failed++
      return { synced, failed, skipped, errors }
    }

    for (const { id } of snapshot.filter((i) => !isCreateSession(i))) {
      // Read the live item: ids may have been remapped and a weight attached
      // after the snapshot was taken.
      let liveQueue = useOfflineStore.getState().queue
      let item = liveQueue.find((i) => i.id === id)
      if (!item) continue

      // Queued late with the temp ids of a session already created: remap it.
      const remap = useOfflineStore.getState().sessionRemaps?.[item.sessionId]
      if (remap) {
        store.remapQueuedSession({ tempSessionId: item.sessionId, ...remap })
        liveQueue = useOfflineStore.getState().queue
        item = liveQueue.find((i) => i.id === id)
        if (!item) continue
      }

      if (rejected.has(item.sessionId)) {
        skipped++
        errors.push(tr('sync.guideSessionRejected', { code: item.codigo_guia, reason: rejected.get(item.sessionId) }))
        discardQueueItem(store, item, tr('sync.reasonSessionRejected', { reason: rejected.get(item.sessionId) }))
        counters.discarded++
        continue
      }

      if (isOfflineSessionId(item.sessionId)) {
        // Its create_session was queued after this sync started: leave it for the next run.
        if (liveQueue.some((i) => isCreateSession(i) && i.tempSessionId === item.sessionId)) continue
        skipped++
        errors.push(tr('sync.guideSessionMissing', { code: item.codigo_guia }))
        discardQueueItem(store, item, tr('sync.reasonSessionMissing'))
        counters.discarded++
        continue
      }

      if (deadSessions.has(item.sessionId)) {
        skipped++
        discardQueueItem(store, item, tr('sync.reasonSessionInvalid'))
        counters.discarded++
        continue
      }

      if (blockedSessions.has(item.sessionId)) continue

      try {
        const res = await api.post(`/DropScan/sessions/${item.sessionId}/scan`, {
          codigo_guia: item.codigo_guia,
          tarima_id: item.tarimaId,
          // Weight captured offline travels with the scan so both land atomically
          ...(item.peso_kg != null ? { peso_kg: item.peso_kg } : {}),
        })
        onQueuedScanLanded(store, item, res.data?.guia?.id)
        store.dequeue(item.id)
        synced++
      } catch (err) {
        const status = err.response?.status
        const data = err.response?.data
        const msg = data?.error || err.message

        if (msg === 'DUPLICADO' && data?.duplicado_en === 'tarima_actual' && data.guia_id != null) {
          onQueuedScanLanded(store, item, data.guia_id)
          store.dequeue(item.id)
          synced++
          continue
        }

        if (msg === 'DUPLICADO' && data?.duplicado_en === 'otra_tarima') {
          const reason = tr('sync.guideOtherPallet', { code: item.codigo_guia, pallet: data.tarima_original })
          const current = useOfflineStore.getState().queue.find((i) => i.id === id)
          discardQueueItem(store, current ?? item, reason)
          counters.discarded++
          failed++
          errors.push(reason)
          continue
        }

        if (status === 404 || (status === 400 && msg?.includes('tarima'))) {
          deadSessions.add(item.sessionId)
          skipped++
          errors.push(tr('sync.guideSessionInvalid', { code: item.codigo_guia }))
          discardQueueItem(store, item, tr('sync.reasonSessionInvalidMsg', { msg }))
          counters.discarded++
          continue
        }

        if (status === 401) {
          failed++
          errors.push(`${item.codigo_guia}: sesión expirada`)
          break
        }

        if (status === 429) {
          failed++
          errors.push(`${item.codigo_guia}: límite de peticiones alcanzado`)
          break
        }

        errors.push(`${item.codigo_guia}: ${msg}`)
        failed++
        // Network errors and 5xx: the server is unreachable or unhealthy, stop and keep everything.
        if (!err.response || status >= 500) break
        // Any other error is specific to this item: keep it queued, hold back the
        // rest of its session to preserve order, and carry on with other sessions.
        blockedSessions.add(item.sessionId)
      }
    }
  } finally {
    // The in-progress flag must clear even if a store update below throws.
    syncInProgress = false
    try {
      endSync(store)
      publishSyncError(store, errors, counters.discarded)
    } catch (finalizeErr) {
      console.error('offline sync finalize failed', finalizeErr?.message)
    }
  }

  return { synced, failed, skipped, errors }
}

let moduleSyncInProgress = false

/** Server message plus the blocking folio number when the 409 names one. */
function rejectionReason(err, msg) {
  const folio = err.response?.data?.folio_numero
  return folio ? tr('sync.withFolio', { msg, folio }) : msg
}

const isFolioCreate = (item) => item.type === 'despacho_create_folio'

function emitFolioRejected(detail) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('despacho:folio-rejected', { detail }))
}

function emitFolioRemap(detail) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('despacho:folio-remap', { detail }))
}

const folioScanLabel = (item) => item.payload?.body?.codigo_caja || item.payload?.codigo_caja || item.type

/** Creates a folio started offline and points its queued scans at the real id. */
async function syncFolioCreate(store, item) {
  const { tempFolioId, body } = item.payload
  const data = await createFolioRemote(body)
  const folio = data?.folio
  if (folio?.id == null) throw new Error('respuesta sin folio')
  store.remapQueuedFolio({ tempFolioId, folioId: folio.id, folio_numero: folio.folio_numero })
  emitFolioRemap({ tempFolioId, folio })
  // The temp snapshot is useless once the folio exists under its real id.
  try { await kvDel(`snap:${folioSnapshotKey(tempFolioId)}`) } catch { /* best effort */ }
}

/**
 * Reads the live module item (folio ids may have been remapped after the
 * snapshot) and decides whether it can be replayed. A Despacho scan that still
 * carries a temp folio id is never posted: it waits for its create, or is dropped
 * with a named error when the create was rejected or is gone.
 * @returns {{ item: object | null, error?: string }}
 */
function liveModuleItem(id, rejectedFolios) {
  const state = useOfflineStore.getState()
  const raw = state.moduleQueue.find((i) => i.id === id)
  if (!raw) return { item: null }
  const item = resolveFolioItem(raw, state.folioRemaps)
  if (!FOLIO_SCAN_TYPES.includes(item.type) || !isOfflineFolioId(item.payload?.folioId)) return { item }

  const tempFolioId = item.payload.folioId
  if (rejectedFolios.has(tempFolioId)) {
    return { item, error: tr('sync.scanFolioRejected', { label: folioScanLabel(item), reason: rejectedFolios.get(tempFolioId) }) }
  }
  if (state.moduleQueue.some((i) => isFolioCreate(i) && i.payload?.tempFolioId === tempFolioId)) return { item: null }
  return { item, error: tr('sync.scanFolioMissing', { label: folioScanLabel(item) }) }
}

/**
 * Replays queued offline events for Surtido, Inventario, and Despacho modules.
 * Folios created offline (`despacho_create_folio`) are created in queue order;
 * their scans are then replayed with the real folio id.
 * Returns { synced, failed, errors }.
 */
export async function syncModuleQueue() {
  const store = useOfflineStore.getState()
  if (moduleSyncInProgress || store.moduleQueue.length === 0) return { synced: 0, failed: 0, errors: [] }
  const { owner, foreignCount } = prepareOwnership(store)
  if (!useOfflineStore.getState().moduleQueue.some((i) => isReplayableBy(i, owner))) {
    if (foreignCount > 0) store.setSyncError(foreignQueueError())
    return { synced: 0, failed: 0, errors: foreignCount > 0 ? [foreignQueueError()] : [] }
  }

  moduleSyncInProgress = true
  beginSync(store)
  let synced = 0
  let failed = 0
  const errors = []
  // tempFolioId -> reason the server rejected its create
  const rejectedFolios = new Map()
  let discarded = 0
  let pendingError = null

  try {
    for (const { id } of useOfflineStore.getState().moduleQueue.filter((i) => isReplayableBy(i, owner))) {
      const { item, error } = liveModuleItem(id, rejectedFolios)
      if (!item) continue
      if (error) {
        discardModuleItem(store, item, error)
        discarded++
        failed++
        errors.push(error)
        continue
      }
      try {
        if (isFolioCreate(item)) {
          await syncFolioCreate(store, item)
        } else if (item.type === 'surtido_event') {
          await addScanEvent(item.payload)
        } else if (item.type === 'inventario_session') {
          await saveInventorySession(item.payload)
        } else if (item.type === 'despacho_order_scan') {
          const { folioId, orderId, ...body } = item.payload
          await addOrderScan(folioId, orderId, body)
        } else if (item.type === 'despacho_folio_scan') {
          await addFolioScan(item.payload.folioId, item.payload.body)
        } else if (item.type === 'recepcion_scan') {
          const { orderId, ...payload } = item.payload
          const response = await scanCode(orderId, payload)
          const outcome = response?.resultado
          if (outcome === 'duplicado' || outcome === 'no_encontrado') {
            const key = outcome === 'duplicado' ? 'sync.recepcionDuplicate' : 'sync.recepcionNotFound'
            const reason = tr(key, { code: payload.codigo_escaneado })
            discardModuleItem(store, item, reason)
            discarded++
            failed++
            errors.push(reason)
            continue
          }
          if (outcome !== 'correcto' || response.event?.id == null) {
            pendingError = tr('sync.recepcionUnconfirmed', { code: payload.codigo_escaneado })
            failed++
            errors.push(pendingError)
            break
          }
        } else if (item.type === 'lote_commit') {
          await commitPickBatch(item.payload)
        } else if (item.type === 'dropscan_peso_update') {
          const { sessionId, guiaId, pesoKg } = item.payload
          await updateGuiaPeso(sessionId, guiaId, pesoKg)
        } else if (item.type === 'recepcion_relocate_ubicacion') {
          // Any scans queued after this action already carry the corrected
          // ubicacion locally (see relocateQueuedRecepcionScans) — this only
          // needs to catch records that were already persisted server-side
          // before the device went offline.
          const { orderId, from, to } = item.payload
          await relocateScanEvents(orderId, from, to)
        } else {
          pendingError = tr('sync.incompatibleEvent', { type: item.type })
          failed++
          errors.push(pendingError)
          break
        }
        store.dequeueModule(item.id)
        synced++
      } catch (err) {
        const status = err.response?.status
        if (status === 401 || status === 429) break
        const msg = err.response?.data?.error || err.message
        // 4xx client errors (except 401/429): item is unrecoverable, discard it and report it
        if (isPermanentRejection(status)) {
          const reason = rejectionReason(err, msg)
          if (isFolioCreate(item)) {
            const tempFolioId = item.payload.tempFolioId
            const existingFolioNumero = err.response?.data?.folio_numero ?? null
            rejectedFolios.set(tempFolioId, reason)
            store.markFolioRejected(tempFolioId, reason, existingFolioNumero)
            emitFolioRejected({ tempFolioId, reason, existingFolioNumero })
          }
          discardModuleItem(store, item, reason)
          discarded++
          failed++
          errors.push(tr('sync.itemDiscarded', { type: item.type, msg }))
        } else {
          // Network / 5xx: keep in queue, stop to preserve order
          failed++
          errors.push(`${item.type}: ${msg}`)
          break
        }
      }
    }
  } finally {
    moduleSyncInProgress = false
    endSync(store)
    publishSyncError(store, pendingError ? [pendingError] : [], discarded)
  }

  return { synced, failed, errors }
}
