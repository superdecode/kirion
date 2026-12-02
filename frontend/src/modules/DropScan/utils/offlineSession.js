/**
 * Helpers for DropScan sessions started without a connection.
 *
 * An offline session lives under temp ids (`offline-<ts>` / `offline-t-<ts>`)
 * until the sync creates it on the server; then the queued scans and the open
 * tab are rewritten to the real ids.
 */

const OFFLINE_SESSION_PREFIX = 'offline-'
export const OFFLINE_TARIMA_CODE = 'OFFLINE'

/** @param {unknown} value @returns {boolean} */
export function isOfflineSessionId(value) {
  return String(value ?? '').startsWith(OFFLINE_SESSION_PREFIX)
}

/**
 * Offline start only when the store reports offline, or the start request
 * failed without any server response (network failure). Never on 4xx/5xx.
 * @param {'online'|'offline'} status
 * @param {unknown} err
 * @returns {boolean}
 */
export function shouldStartOffline(status, err) {
  if (status === 'offline') return true
  return Boolean(err) && !err.response
}

/**
 * @param {{ empresaId: number, canalId: number, operadorPayload: object, now?: number }} input
 * @returns {{ session: object, tarima: object, createItem: object }}
 */
export function buildOfflineSession({ empresaId, canalId, operadorPayload, now = Date.now() }) {
  const startedAt = new Date(now).toISOString()
  const session = {
    id: `${OFFLINE_SESSION_PREFIX}${now}`,
    offline: true,
    empresa_id: empresaId,
    canal_id: canalId,
    fecha_inicio: startedAt,
    usuario_operador: operadorPayload?.usuario_operador || null,
  }
  const tarima = {
    id: `${OFFLINE_SESSION_PREFIX}t-${now}`,
    codigo: OFFLINE_TARIMA_CODE,
    offline: true,
    estado: 'EN_PROCESO',
    cantidad_guias: 0,
    empresa_id: empresaId,
    canal_id: canalId,
    fecha_inicio: startedAt,
  }
  const createItem = {
    id: now + Math.random(),
    kind: 'create_session',
    tempSessionId: session.id,
    empresa_id: empresaId,
    canal_id: canalId,
    operadorPayload: { ...operadorPayload },
    tarimaTempId: tarima.id,
    timestamp: startedAt,
  }
  return { session, tarima, createItem }
}

/**
 * Rewrites queued items that depend on an offline session to its real ids.
 * Untouched items keep their identity.
 * @param {object[]} queue
 * @param {{ tempSessionId: string, tarimaTempId: string, sessionId: number, tarimaId: number|null }} ids
 * @returns {object[]}
 */
export function remapQueueItems(queue, { tempSessionId, tarimaTempId, sessionId, tarimaId }) {
  return queue.map((item) => {
    if (item.kind === 'create_session' || item.sessionId !== tempSessionId) return item
    return {
      ...item,
      sessionId,
      tarimaId: item.tarimaId === tarimaTempId ? tarimaId : item.tarimaId,
    }
  })
}

/**
 * Resolves ids of a session that was already created on the server, so a scan
 * queued late with the temp ids (stale render closure) is remapped, not lost.
 * @param {number|string} sessionId
 * @param {number|string|null} tarimaId
 * @param {Record<string, { sessionId: number, tarimaTempId: string, tarimaId: number|null }>} [remaps]
 * @returns {{ sessionId: number|string, tarimaId: number|string|null }}
 */
export function resolveRemappedIds(sessionId, tarimaId, remaps) {
  const remap = remaps?.[sessionId]
  if (!remap) return { sessionId, tarimaId }
  return {
    sessionId: remap.sessionId,
    tarimaId: tarimaId === remap.tarimaTempId ? remap.tarimaId : tarimaId,
  }
}

const stripOffline = ({ offline: _offline, ...rest }) => rest

/**
 * Replaces the temp session/tarima of the matching tab with the server ones.
 * The local guide count is kept: queued scans may not have landed yet.
 * @param {object[]} tabs
 * @param {{ tempSessionId: string, sesion: object, tarima: object|null }} detail
 * @returns {object[]}
 */
export function applySessionRemap(tabs, { tempSessionId, sesion, tarima }) {
  if (!tabs.some((tab) => tab.session?.id === tempSessionId)) return tabs
  return tabs.map((tab) => {
    if (tab.session?.id !== tempSessionId) return tab
    const localCount = tab.tarima?.cantidad_guias || 0
    return {
      ...tab,
      session: { ...stripOffline(tab.session), ...sesion },
      tarima: tarima
        ? { ...stripOffline(tab.tarima || {}), ...tarima, cantidad_guias: Math.max(localCount, tarima.cantidad_guias || 0) }
        : tab.tarima,
    }
  })
}

export const OFFLINE_TABS_KEY = 'dropscan-offline-tabs'

/**
 * Tabs whose session only exists offline, reduced to serializable state.
 * @param {object[]} tabs
 * @returns {object[]}
 */
export function pickOfflineTabs(tabs) {
  return tabs
    .filter((tab) => isOfflineSessionId(tab.session?.id))
    .map((tab) => ({ ...tab, isScanning: false, isStarting: false, scanInput: '' }))
}

/**
 * Writes the offline tabs, or clears the key when none remain.
 * @param {Storage} storage
 * @param {object[]} tabs
 */
export function saveOfflineTabs(storage, tabs) {
  try {
    const offlineTabs = pickOfflineTabs(tabs)
    if (offlineTabs.length === 0) storage.removeItem(OFFLINE_TABS_KEY)
    else storage.setItem(OFFLINE_TABS_KEY, JSON.stringify(offlineTabs))
  } catch {
    // Storage full or blocked: the queue still holds the scans, only the tab is lost.
  }
}

/**
 * Reads persisted offline tabs. Tabs whose session was already created on the
 * server (present in `sessionRemaps`) are dropped: the server restore returns them.
 * @param {Storage} storage
 * @param {Record<string, unknown>} [sessionRemaps]
 * @returns {object[]}
 */
export function loadOfflineTabs(storage, sessionRemaps = {}, rejectedSessions = {}) {
  try {
    const parsed = JSON.parse(storage.getItem(OFFLINE_TABS_KEY) || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((tab) => isOfflineSessionId(tab?.session?.id) && !sessionRemaps[tab.session.id] && !rejectedSessions[tab.session.id])
  } catch {
    return []
  }
}

/** True when the queued create_session of this temp session was rejected. */
export function isRejectedSession(store, id) {
  return Boolean(id != null && store?.rejectedSessions?.[id])
}

/** Drops tabs whose offline session was rejected. Returns the same array when nothing changes. */
export function dropRejectedTabs(tabs, rejectedSessions = {}) {
  const next = tabs.filter((tab) => !rejectedSessions[tab.session?.id])
  return next.length === tabs.length ? tabs : next
}

/** Drops offline tabs whose temp id was already remapped to a server session. */
export function dropRemappedTabs(tabs, sessionRemaps = {}) {
  const next = tabs.filter((tab) => !(isOfflineSessionId(tab.session?.id) && sessionRemaps[tab.session.id]))
  return next.length === tabs.length ? tabs : next
}

/**
 * An offline tab can be closed locally when its create is no longer queued
 * (rejected, or never persisted) or was rejected.
 */
export function canCloseOfflineTabLocally(queue, tempSessionId, rejectedSessions = {}) {
  if (rejectedSessions[tempSessionId]) return true
  return !(queue || []).some((i) => i.kind === 'create_session' && i.tempSessionId === tempSessionId)
}
