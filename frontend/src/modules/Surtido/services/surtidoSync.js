import { useSurtidoStore } from '../stores/surtidoStore'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { getCurrentOwner, isReplayableBy } from '../../../core/offline/currentOwner'
import { queueItemToLetter } from '../../../core/services/offlineRejections'
import { tr } from '../../../core/utils/tr'
import { createScanSession, updateScanSession, addScanEvent, addManualScanEvent, upsertOrderTracking } from './surtidoService'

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
  if (item.kind === 'tracking') return upsertOrderTracking(item.payload.obc, item.payload.body)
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
  return item.kind === 'create_session' || item.kind === 'tracking' ? undefined : item.payload?.[sessionIdField(item)]
}

function remapPendingItem(item, id, realId) {
  return id === realId ? item : { ...item, payload: { ...item.payload, [sessionIdField(item)]: realId } }
}

// A close can reach the persisted queue before the last scan. Keep closes last
// (and order-tracking status updates after them) while preserving FIFO within each group.
const REPLAY_RANK = { finalize: 1, tracking: 2 }
function closeLast(a, b) {
  return (REPLAY_RANK[a.kind] || 0) - (REPLAY_RANK[b.kind] || 0)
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

function isRetryableTrackingError(error) {
  return !error?.response || [502, 503, 504].includes(error.response.status)
}

/**
 * Updates an order's tracking status without losing it when the network is down:
 * offline (or on a network/5xx failure) the update is queued and replayed by
 * syncSurtidoPendingQueue. Only the latest status per order is kept. Permanent
 * rejections (4xx) are dropped like before — they would never succeed on replay.
 */
export async function upsertOrderTrackingOrQueue(obc, body) {
  const enqueue = () => {
    useSurtidoStore.setState((s) => ({
      pendingSync: s.pendingSync.filter((i) => !(i.kind === 'tracking' && i.payload?.obc === obc)),
    }))
    useSurtidoStore.getState().enqueueSync({
      key: `TRACKING_${obc}_${Date.now()}`,
      kind: 'tracking',
      payload: { obc, body },
    })
  }
  if (useOfflineStore.getState().status === 'offline') return enqueue()
  try {
    await upsertOrderTracking(obc, body)
  } catch (error) {
    if (isRetryableTrackingError(error)) enqueue()
  }
}

/**
 * An offline-created session is rejected with 409 when another operator already has that
 * order open. Those scans are NOT lost: the session is flagged `blocked` and kept (with its
 * scans) until the operator chooses to close the other session and retry (force) or discard.
 */
function isSessionConflict(item, error) {
  const res = error?.response
  return item.kind === 'create_session' && res?.status === 409
    && res?.data?.details?.status === 'open' && !item.payload?.body?.force
}

function blockedTempIds(queue) {
  return new Set(queue.filter((i) => i.kind === 'create_session' && i.blocked).map((i) => i.tempSessionId))
}

function isHeldByConflict(item, blockedTemps) {
  if (item.kind === 'create_session') return Boolean(item.blocked)
  const id = pendingSessionId(item)
  return id != null && blockedTemps.has(id)
}

export function listSessionConflicts() {
  const pending = useSurtidoStore.getState().pendingSync
  return pending.filter((i) => i.kind === 'create_session' && i.blocked).map((i) => ({
    key: i.key,
    tempSessionId: i.tempSessionId,
    order: i.payload?.body?.outbound_order_no || '',
    operator: i.blocked.operator || '',
    pendingCount: pending.filter((p) => p.key !== i.key && pendingSessionId(p) === i.tempSessionId).length,
  }))
}

/** Closes the other operator's session (force) and replays the held scans. */
export async function retrySessionConflict(key) {
  useSurtidoStore.setState((state) => ({
    pendingSync: state.pendingSync.map((i) => {
      if (i.key !== key || i.kind !== 'create_session') return i
      const { blocked, ...rest } = i
      return { ...rest, payload: { ...i.payload, body: { ...i.payload?.body, force: true } } }
    }),
  }))
  return syncSurtidoPendingQueue()
}

/** Gives up on a blocked session: it and its scans go to the rejected list. Returns how many were archived. */
export async function discardSessionConflict(key) {
  const pending = useSurtidoStore.getState().pendingSync
  const create = pending.find((i) => i.key === key && i.kind === 'create_session')
  if (!create) return 0
  const order = create.payload?.body?.outbound_order_no || create.tempSessionId
  const reason = tr('surtido.validacion.syncSessionConflict', { order, reason: `HTTP 409: ${create.blocked?.operator || ''}` })
  const group = [create, ...pending.filter((p) => p.key !== key && pendingSessionId(p) === create.tempSessionId)]
  const archived = []
  for (const item of group) {
    if (!await addRejectedItem(item, reason)) break
    archived.push(item.key)
  }
  if (archived.length) useSurtidoStore.getState().markSynced(archived)
  return archived.length
}

let syncInProgress = false

export async function syncSurtidoPendingQueue(onSessionRemap) {
  // Per-item ownership: replay only the current user's items. Unstamped items are
  // legacy data (persisted, or written by Validacion.jsx directly, before stamping
  // existed): the first sync of a user adopts them once and stamps them.
  const owner = getCurrentOwner()
  const owned = useSurtidoStore.getState().pendingSync.filter((i) => isReplayableBy(i, owner))
  const heldTemps = blockedTempIds(owned)
  const queue = owned.filter((i) => !isHeldByConflict(i, heldTemps))
  if (queue.length === 0 || syncInProgress || useOfflineStore.getState().status === 'offline') {
    return { synced: 0, rejected: 0, pending: owned.length }
  }

  const processed = new Set()
  const degraded = []
  let synced = 0
  let rejected = 0
  let syncError = null
  const conflicts = []
  const skipped = new Set()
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
      if (processed.has(queued.key) || skipped.has(queued.key)) continue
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

        if (isSessionConflict(item, error)) {
          const details = error.response.data.details
          const blocked = { operator: details.operator || '', sessionId: details.session_id || null, at: Date.now() }
          useSurtidoStore.setState((state) => ({
            pendingSync: state.pendingSync.map((p) => (p.key === queued.key ? { ...p, blocked } : p)),
          }))
          orderedQueue.filter((p) => pendingSessionId(p) === item.tempSessionId).forEach((p) => skipped.add(p.key))
          conflicts.push({ key: queued.key, order: item.payload?.body?.outbound_order_no || '', operator: blocked.operator })
          continue
        }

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
  if (synced > 0) notifyValidation('surtido:synced', { synced })
  for (const payload of degraded) notifyValidation('surtido:scan-degraded', payload)
  for (const detail of conflicts) notifyValidation('surtido:session-conflict', detail)
  const result = { synced, rejected, pending: useSurtidoStore.getState().pendingSync.length }
  return {
    ...result,
    ...(degraded.length ? { degraded: degraded.length } : {}),
    ...(conflicts.length ? { conflicts: conflicts.length } : {}),
  }
}
