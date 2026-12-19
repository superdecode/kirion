import api from './api'
import { useOfflineStore } from '../stores/offlineStore'
import { getCurrentOwner, splitByOwner, isReplayableBy } from '../offline/currentOwner'
import { addScanEvent } from '../../modules/Surtido/services/surtidoService'
import { saveInventorySession } from '../../modules/Inventario/services/inventarioService'
import { addOrderScan, addFolioScan, createFolioRemote, folioSnapshotKey } from '../../modules/Despacho/services/despachoService'
import { FOLIO_SCAN_TYPES, isOfflineFolioId, resolveFolioItem } from '../../modules/Despacho/utils/offlineFolio'
import { scanCode, relocateScanEvents } from '../../modules/Recepcion/services/recepcionService'
import { commitPickBatch } from '../../modules/Surtido/services/surtidoService'
import { excludeOrdersFromPayload } from '../../modules/Surtido/utils/loteDraft'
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

class RejectionArchiveError extends Error {}

/** Removes an item only after the rejection archive confirms persistence of its latest capture. */
async function archiveRejectedItem(store, item, reason, queue, dequeue) {
  const getQueued = () => useOfflineStore.getState()[queue].find(({ id }) => id === item.id)
  let current = getQueued()
  while (current) {
    if (!await store.addDeadLetter(queueItemToLetter(item, reason))) {
      throw new RejectionArchiveError(tr('sync.rejectionNotStored', { reason }))
    }
    const latest = getQueued()
    if (latest === current) {
      dequeue(item.id)
      return
    }
    // A weight or other capture detail can change while IndexedDB is writing.
    current = latest
    item = latest
  }
}

function archiveQueueItem(store, item, reason) {
  const current = useOfflineStore.getState().queue.find(({ id }) => id === item.id)
  return archiveRejectedItem(store, current ?? item, reason, 'queue', store.dequeue)
}

function archiveModuleItem(store, item, reason) {
  return archiveRejectedItem(store, item, reason, 'moduleQueue', store.dequeueModule)
}

function replayError(err) {
  return err instanceof RejectionArchiveError
    ? err.message
    : tr('sync.replayFailed', { msg: err.message })
}

function finishSync(store, errors, discarded) {
  try {
    endSync(store)
  } finally {
    publishSyncError(store, errors, discarded)
  }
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
        store.markSessionRejected(item.tempSessionId, msg)
        await archiveQueueItem(store, item, msg)
        counters.discarded++
        emitSessionRejected({ tempSessionId: item.tempSessionId, reason: msg })
        continue
      }
      errors.push(tr('sync.sessionError', { msg }))
      return false
    }
  }
  return true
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

  let synced = 0
  let failed = 0
  let skipped = 0
  const errors = []
  const deadSessions = new Set()
  // Sessions with an item that failed for good: later items stay queued, in order.
  const blockedSessions = new Set()
  const counters = { discarded: 0 }

  syncInProgress = true
  try {
    beginSync(store)
    const { owner, foreignCount } = prepareOwnership(store)
    const snapshot = useOfflineStore.getState().queue.filter((i) => isReplayableBy(i, owner))
    if (snapshot.length === 0) {
      skipped = foreignCount
      if (foreignCount > 0) errors.push(foreignQueueError())
      return { synced, failed, skipped, errors }
    }
    store.setSyncError(null)
    if (!await syncSessionCreates(store, snapshot.filter(isCreateSession), errors, counters)) {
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

      const rejection = useOfflineStore.getState().rejectedSessions?.[item.sessionId]
      if (rejection) {
        await archiveQueueItem(store, item, tr('sync.reasonSessionRejected', { reason: rejection }))
        skipped++
        errors.push(tr('sync.guideSessionRejected', { code: item.codigo_guia, reason: rejection }))
        counters.discarded++
        continue
      }

      if (isOfflineSessionId(item.sessionId)) {
        // Its create_session was queued after this sync started: leave it for the next run.
        if (liveQueue.some((i) => isCreateSession(i) && i.tempSessionId === item.sessionId)) continue
        await archiveQueueItem(store, item, tr('sync.reasonSessionMissing'))
        skipped++
        errors.push(tr('sync.guideSessionMissing', { code: item.codigo_guia }))
        counters.discarded++
        continue
      }

      if (deadSessions.has(item.sessionId)) {
        await archiveQueueItem(store, item, tr('sync.reasonSessionInvalid'))
        skipped++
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
          await archiveQueueItem(store, item, reason)
          counters.discarded++
          failed++
          errors.push(reason)
          continue
        }

        if (status === 404 || (status === 400 && msg?.includes('tarima'))) {
          deadSessions.add(item.sessionId)
          await archiveQueueItem(store, item, tr('sync.reasonSessionInvalidMsg', { msg }))
          skipped++
          errors.push(tr('sync.guideSessionInvalid', { code: item.codigo_guia }))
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
  } catch (err) {
    failed++
    errors.push(replayError(err))
  } finally {
    try {
      finishSync(store, errors, counters.discarded)
    } finally {
      syncInProgress = false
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

/**
 * Lote en cola rechazado por ordenes ya validadas: confirma el resto y archiva el original para revision.
 * Si confirmar el resto falla, el lote completo se archiva igual que antes (nunca se pierde en silencio).
 */
async function resolveLoteConflict(store, item, data) {
  const conflicting = (data.details?.orders ?? []).map((o) => o.outbound_order_no)
  const remaining = excludeOrdersFromPayload(item.payload, conflicting)
  let saved = false
  if (remaining.orders.length > 0) {
    try {
      await commitPickBatch(remaining)
      saved = true
    } catch { /* se archiva completo abajo */ }
  }
  const message = tr(saved ? 'sync.loteConflictPartial' : 'sync.loteConflict', { orders: conflicting.join(', ') })
  await archiveModuleItem(store, item, message)
  return { saved, message }
}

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
function liveModuleItem(id) {
  const state = useOfflineStore.getState()
  const raw = state.moduleQueue.find((i) => i.id === id)
  if (!raw) return { item: null }
  const item = resolveFolioItem(raw, state.folioRemaps)
  if (!FOLIO_SCAN_TYPES.includes(item.type) || !isOfflineFolioId(item.payload?.folioId)) return { item }

  const tempFolioId = item.payload.folioId
  const rejection = state.rejectedFolios?.[tempFolioId]
  if (rejection) {
    return { item, error: tr('sync.scanFolioRejected', { label: folioScanLabel(item), reason: rejection }) }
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

  let synced = 0
  let failed = 0
  const errors = []
  let discarded = 0
  let pendingError = null

  moduleSyncInProgress = true
  try {
    beginSync(store)
    const { owner, foreignCount } = prepareOwnership(store)
    const snapshot = useOfflineStore.getState().moduleQueue.filter((i) => isReplayableBy(i, owner))
    if (snapshot.length === 0) {
      if (foreignCount > 0) {
        pendingError = foreignQueueError()
        errors.push(pendingError)
      }
      return { synced, failed, errors }
    }
    for (const { id } of snapshot) {
      const { item, error } = liveModuleItem(id)
      if (!item) continue
      if (error) {
        await archiveModuleItem(store, item, error)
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
            await archiveModuleItem(store, item, reason)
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
        if (err instanceof RejectionArchiveError) throw err
        const status = err.response?.status
        if (status === 401 || status === 429) break
        const msg = err.response?.data?.error || err.message
        // Un lote con ordenes ya validadas por otra via no se descarta entero: se guardan las que faltan y solo
        // las ya validadas quedan archivadas (con su detalle) para revisarlas.
        if (item.type === 'lote_commit' && err.response?.data?.code === 'ORDERS_ALREADY_VALIDATED') {
          const outcome = await resolveLoteConflict(store, item, err.response.data)
          if (outcome.saved) synced++
          discarded++
          errors.push(outcome.message)
          continue
        }
        // 4xx client errors (except 401/429): item is unrecoverable, discard it and report it
        if (isPermanentRejection(status)) {
          const reason = rejectionReason(err, msg)
          if (isFolioCreate(item)) {
            const tempFolioId = item.payload.tempFolioId
            const existingFolioNumero = err.response?.data?.folio_numero ?? null
            store.markFolioRejected(tempFolioId, reason, existingFolioNumero)
            emitFolioRejected({ tempFolioId, reason, existingFolioNumero })
          }
          await archiveModuleItem(store, item, reason)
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
  } catch (err) {
    failed++
    pendingError = replayError(err)
    errors.push(pendingError)
  } finally {
    try {
      finishSync(store, pendingError ? [pendingError] : [], discarded)
    } finally {
      moduleSyncInProgress = false
    }
  }

  return { synced, failed, errors }
}
