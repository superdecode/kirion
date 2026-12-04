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
 * onSessionRemap(tempId, realId) is called whenever an offline-created session's
 * temp id gets replaced by its real server id, so a mounted Validacion.jsx can
 * update its own local sessionId state to match.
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

function sessionIdField(item) {
  return item.kind === 'ubicacion' || item.kind === 'finalize' ? 'id' : 'session_id'
}

function pendingSessionId(item) {
  return item.kind === 'create_session' ? undefined : item.payload?.[sessionIdField(item)]
}

function remapPendingItem(item, sessionIds) {
  const realId = sessionIds.get(pendingSessionId(item))
  return realId == null ? item : { ...item, payload: { ...item.payload, [sessionIdField(item)]: realId } }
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
  if (owner) {
    useSurtidoStore.setState((state) => ({
      pendingSync: state.pendingSync.some((i) => !i.owner)
        ? state.pendingSync.map((i) => (i.owner ? i : { ...i, owner }))
        : state.pendingSync,
    }))
  }
  const queue = useSurtidoStore.getState().pendingSync.filter((i) => isReplayableBy(i, owner))
  if (queue.length === 0 || syncInProgress || useOfflineStore.getState().status === 'offline') {
    return { synced: 0, rejected: 0, pending: queue.length }
  }

  syncInProgress = true
  try {
    const processed = new Set()
    const sessionIds = new Map()
    let synced = 0
    let rejected = 0
    const orderedQueue = [...queue].sort(closeLast)
    for (const queued of orderedQueue) {
      if (processed.has(queued.key)) continue
      const item = remapPendingItem(queued, sessionIds)
      const sessionId = pendingSessionId(item)
      if (isOfflineSessionId(sessionId)) {
        await addRejectedItem(item, tr('surtido.validacion.syncSessionMissing', { sessionId }))
        processed.add(item.key)
        rejected += 1
        continue
      }

      let replayed
      try {
        replayed = await replayPendingValidation(item)
      } catch (error) {
        // Retryable errors stop replay so later requests stay in FIFO order.
        if (!isPermanentSyncError(error)) break

        const reason = rejectionReason(item, error.response)
        await addRejectedItem(item, reason)
        processed.add(item.key)
        rejected += 1
        if (item.kind === 'create_session' && isOfflineSessionId(item.tempSessionId)) {
          // Archive dependents with the order and cause even if another request
          // blocks replay before their position in the queue.
          const dependents = useSurtidoStore.getState().pendingSync.filter((pending) =>
            !processed.has(pending.key)
            && pendingSessionId(pending) === item.tempSessionId
            && isReplayableBy(pending, owner))
            .sort(closeLast)
          const dependentReason = tr('surtido.validacion.syncSessionDependentRejected', { reason })
          await Promise.all(dependents.map((pending) => addRejectedItem(pending, dependentReason)))
          for (const pending of dependents) processed.add(pending.key)
          rejected += dependents.length
        }
        continue
      }

      if (item.kind === 'create_session' && replayed?.data?.id && isOfflineSessionId(item.tempSessionId)) {
        sessionIds.set(item.tempSessionId, replayed.data.id)
        useSurtidoStore.setState((state) => ({
          pendingSync: state.pendingSync.map((pending) => (
            isReplayableBy(pending, owner) ? remapPendingItem(pending, sessionIds) : pending
          )),
        }))
        onSessionRemap?.(item.tempSessionId, replayed.data.id)
      }
      processed.add(item.key)
      synced += 1
    }
    if (processed.size) useSurtidoStore.getState().markSynced([...processed])
    return { synced, rejected, pending: useSurtidoStore.getState().pendingSync.length }
  } finally {
    syncInProgress = false
  }
}
