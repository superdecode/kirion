import { useSurtidoStore } from '../stores/surtidoStore'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { getCurrentOwner, isReplayableBy } from '../../../core/offline/currentOwner'
import { queueItemToLetter } from '../../../core/services/offlineRejections'
import { tr } from '../../../core/utils/tr'
import { createScanSession, updateScanSession, addScanEvent, addManualScanEvent } from './surtidoService'

/**
 * Replays Surtido's offline validation queue (scans, manual entries, ubicacion
 * updates, session closes, and offline-created sessions).
 *
 * This used to live only inside Validacion.jsx's own 30s interval, which meant
 * queued items stopped retrying the moment the operator navigated away from that
 * screen — the app-wide connection banner knew nothing about this queue (it only
 * drives the generic offline/module queues used by the other modules), so a scan
 * that failed once could sit unsynced indefinitely if the operator moved on to a
 * different order before it cleared. Both Validacion.jsx's interval and the
 * app-wide ConnectionBanner now call this single function, sharing one
 * module-level lock so they never run concurrently.
 *
 * The store keeps session remaps across reloads. The browser event reaches
 * mounted validation tabs regardless of which caller starts replay.
 */

function replayPendingValidation(item) {
  if (item.kind === 'create_session') return createScanSession(item.payload.body)
  if (item.kind === 'manual') return addManualScanEvent(item.payload)
  if (sessionIdField(item) === 'id') {
    return updateScanSession(item.payload.id, item.payload.body)
  }
  return addScanEvent(item.payload)
}

function isPermanentSyncError(error) {
  const status = error?.response?.status
  // 401/403 mean the request was rejected by auth/permission middleware, not that
  // the payload itself is invalid — treating them as permanent silently discarded
  // real scans from the offline replay queue whenever a token/tenant/permission
  // hiccup coincided with a sync attempt. Keep retrying those like network errors
  // instead of marking the box as "processed" when it was never actually saved.
  return status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 408 && status !== 429
}

export function isOfflineSessionId(value) {
  return String(value ?? '').startsWith('offline-')
}

export function resolveSurtidoSessionId(id, owner = getCurrentOwner()) {
  if (!isOfflineSessionId(id)) return id
  const remap = useSurtidoStore.getState().sessionRemaps[id]
  return remap && isReplayableBy(remap, owner) ? remap.id : id
}

export async function submitSurtidoScan(send, payload) {
  const sessionId = resolveSurtidoSessionId(payload.session_id)
  // The mutation's existing error handler queues the scan until creation succeeds.
  if (isOfflineSessionId(sessionId)) throw new Error('Offline session pending sync')
  return send(sessionId === payload.session_id ? payload : { ...payload, session_id: sessionId })
}

function notifyValidation(type, detail) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(type, { detail }))
}

function sessionIdField(item) {
  return item.kind === 'ubicacion' || item.kind === 'finalize' ? 'id' : 'session_id'
}

function pendingSessionId(item) {
  return item.kind === 'create_session' ? undefined : item.payload?.[sessionIdField(item)]
}

function remapPendingItem(item, id, realId) {
  return id === realId ? item : { ...item, payload: { ...item.payload, [sessionIdField(item)]: realId } }
}

// A close can reach the persisted queue before the last scan. Keep closes last
// while preserving FIFO within each group.
function closeLast(a, b) {
  return Number(a.kind === 'finalize') - Number(b.kind === 'finalize')
}

function rejectionReason(item, { status, data }) {
  const detail = data?.error || data?.message
  const reason = detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`
  if (item.kind !== 'create_session') return reason

  const body = item.payload?.body
  const order = body?.outbound_order_no || item.tempSessionId
  if (status === 409 && data?.details?.status === 'open' && !body?.force) {
    return tr('surtido.validacion.syncSessionConflict', { order, reason })
  }
  return tr('surtido.validacion.syncSessionRejected', { order, reason })
}

function addRejectedItem(item, reason) {
  return useOfflineStore.getState().addDeadLetter(queueItemToLetter({
    id: item.key,
    type: `surtido_${item.kind || 'scan'}`,
    payload: item.payload,
  }, reason))
}

let syncInProgress = false

export async function syncSurtidoPendingQueue(onSessionRemap) {
  // Per-item ownership: replay only the current user's items. Unstamped items are
  // legacy data (persisted, or written by Validacion.jsx directly, before stamping
  // existed): the first sync of a user adopts them once and stamps them.
  const owner = getCurrentOwner()
  const queue = useSurtidoStore.getState().pendingSync.filter((i) => isReplayableBy(i, owner))
  if (queue.length === 0 || syncInProgress || useOfflineStore.getState().status === 'offline') {
    return { synced: 0, rejected: 0, pending: queue.length }
  }

  const processed = new Set()
  const degraded = []
  let synced = 0
  let rejected = 0
  let syncError = null
  const archive = async (item, reason) => {
    if (!await addRejectedItem(item, reason)) {
      syncError = tr('sync.rejectionNotStored', { reason })
      return false
    }
    return true
  }

  syncInProgress = true
  try {
    if (owner && queue.some((i) => !i.owner)) {
      useSurtidoStore.setState((state) => ({
        pendingSync: state.pendingSync.map((i) => (i.owner ? i : { ...i, owner })),
      }))
    }
    const orderedQueue = [...queue].sort(closeLast)
    for (const queued of orderedQueue) {
      if (processed.has(queued.key)) continue
      const id = pendingSessionId(queued)
      const item = remapPendingItem(queued, id, resolveSurtidoSessionId(id, owner))
      const sessionId = pendingSessionId(item)
      if (isOfflineSessionId(sessionId)) {
        if (!await archive(item, tr('surtido.validacion.syncSessionMissing', { sessionId }))) break
        processed.add(item.key)
        rejected += 1
        continue
      }

      let replayed
      try {
        const tempId = item.tempSessionId
        const knownId = item.kind === 'create_session' && resolveSurtidoSessionId(tempId, owner)
        replayed = knownId && knownId !== tempId ? { data: { id: knownId } } : await replayPendingValidation(item)
      } catch (error) {
        // Retryable errors stop replay so later requests stay in FIFO order.
        if (!isPermanentSyncError(error)) break

        const reason = rejectionReason(item, error.response)
        if (!await archive(item, reason)) break
        if (item.kind === 'create_session' && isOfflineSessionId(item.tempSessionId)) {
          // Archive dependents with the order and cause even if another request
          // blocks replay before their position in the queue.
          const dependents = useSurtidoStore.getState().pendingSync.filter((pending) =>
            !processed.has(pending.key)
            && pendingSessionId(pending) === item.tempSessionId
            && isReplayableBy(pending, owner))
            .sort(closeLast)
          const dependentReason = tr('surtido.validacion.syncSessionDependentRejected', { reason })
          for (const pending of dependents) {
            if (!await archive(pending, dependentReason)) break
            processed.add(pending.key)
            rejected += 1
          }
          // Keep the create pending until its remaining dependents retain the order's rejection reason.
          if (syncError) break
        }
        processed.add(item.key)
        rejected += 1
        continue
      }

      if (item.kind === 'create_session' && replayed?.data?.id && isOfflineSessionId(item.tempSessionId)) {
        const tempId = item.tempSessionId
        const realId = replayed.data.id
        useSurtidoStore.setState((state) => ({
          sessionRemaps: { ...state.sessionRemaps, [tempId]: { id: realId, owner } },
          pendingSync: state.pendingSync.map((pending) => (
            pendingSessionId(pending) === tempId && isReplayableBy(pending, owner)
              ? remapPendingItem(pending, tempId, realId)
              : pending
          )),
        }))
        notifyValidation('surtido:session-remap', { tempId, realId })
        onSessionRemap?.(tempId, realId)
      }
      processed.add(item.key)
      if (sessionId != null && sessionIdField(item) === 'session_id'
        && item.payload.scan_result === 'ok' && replayed?.data?.scan_result === 'duplicate') {
        degraded.push(item.payload)
      } else {
        synced += 1
      }
    }
    if (processed.size) useSurtidoStore.getState().markSynced([...processed])
  } catch (err) {
    syncError = tr('sync.replayFailed', { msg: err.message })
  } finally {
    syncInProgress = false
  }
  if (syncError) useOfflineStore.getState().setSyncError(syncError)
  for (const payload of degraded) notifyValidation('surtido:scan-degraded', payload)
  const result = { synced, rejected, pending: useSurtidoStore.getState().pendingSync.length }
  return degraded.length ? { ...result, degraded: degraded.length } : result
}
