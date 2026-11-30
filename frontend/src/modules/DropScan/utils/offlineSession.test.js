import { describe, it, expect } from 'vitest'
import {
  isOfflineSessionId,
  shouldStartOffline,
  buildOfflineSession,
  remapQueueItems,
  applySessionRemap,
  resolveRemappedIds,
  saveOfflineTabs,
  loadOfflineTabs,
  OFFLINE_TABS_KEY,
} from './offlineSession'

describe('isOfflineSessionId', () => {
  it('detects temp ids only', () => {
    expect(isOfflineSessionId('offline-123')).toBe(true)
    expect(isOfflineSessionId(55)).toBe(false)
    expect(isOfflineSessionId(null)).toBe(false)
  })
})

describe('shouldStartOffline', () => {
  it('starts offline when the store says offline', () => {
    expect(shouldStartOffline('offline', null)).toBe(true)
  })
  it('starts offline on a network failure without response', () => {
    expect(shouldStartOffline('online', new Error('Network Error'))).toBe(true)
  })
  it('never starts offline on a server response', () => {
    expect(shouldStartOffline('online', { response: { status: 500 } })).toBe(false)
    expect(shouldStartOffline('online', { response: { status: 409 } })).toBe(false)
  })
  it('does not start offline when online with no error', () => {
    expect(shouldStartOffline('online', null)).toBe(false)
  })
})

describe('buildOfflineSession', () => {
  it('builds session, tarima and the create_session queue item from one timestamp', () => {
    const now = 1700000000000
    const { session, tarima, createItem } = buildOfflineSession({
      empresaId: 3,
      canalId: 4,
      operadorPayload: { usuario_operador: 'Ana' },
      now,
    })
    expect(session).toMatchObject({ id: `offline-${now}`, offline: true, empresa_id: 3, canal_id: 4 })
    expect(session.fecha_inicio).toBe(new Date(now).toISOString())
    expect(tarima).toMatchObject({ id: `offline-t-${now}`, codigo: 'OFFLINE', offline: true, cantidad_guias: 0 })
    expect(createItem).toMatchObject({
      kind: 'create_session',
      tempSessionId: session.id,
      tarimaTempId: tarima.id,
      empresa_id: 3,
      canal_id: 4,
      operadorPayload: { usuario_operador: 'Ana' },
    })
    expect(typeof createItem.id).toBe('number')
    expect(typeof createItem.timestamp).toBe('string')
  })
})

describe('remapQueueItems', () => {
  const ids = { tempSessionId: 'offline-1', tarimaTempId: 'offline-t-1', sessionId: 55, tarimaId: 77 }

  it('rewrites only dependent items and returns new objects', () => {
    const queue = [
      { id: 1, sessionId: 'offline-1', tarimaId: 'offline-t-1', codigo_guia: 'A' },
      { id: 2, sessionId: 'offline-1', tarimaId: 99, codigo_guia: 'B' },
      { id: 3, sessionId: 9, tarimaId: 10, codigo_guia: 'C' },
    ]
    const next = remapQueueItems(queue, ids)
    expect(next).toEqual([
      { id: 1, sessionId: 55, tarimaId: 77, codigo_guia: 'A' },
      { id: 2, sessionId: 55, tarimaId: 99, codigo_guia: 'B' },
      { id: 3, sessionId: 9, tarimaId: 10, codigo_guia: 'C' },
    ])
    expect(queue[0].sessionId).toBe('offline-1')
    expect(next[2]).toBe(queue[2])
  })
})

describe('applySessionRemap', () => {
  it('swaps the temp session and tarima for the real ones keeping local counts', () => {
    const tabs = [
      {
        tabId: 1,
        session: { id: 'offline-1', offline: true, fecha_inicio: 'x' },
        tarima: { id: 'offline-t-1', codigo: 'OFFLINE', offline: true, cantidad_guias: 2 },
        guias: [{ id: 'offline-9' }],
      },
      { tabId: 2, session: { id: 9 }, tarima: { id: 10 } },
    ]
    const next = applySessionRemap(tabs, {
      tempSessionId: 'offline-1',
      sesion: { id: 55, fecha_inicio: 'y' },
      tarima: { id: 77, codigo: 'T-77', cantidad_guias: 0 },
    })
    expect(next[0].session).toEqual({ id: 55, fecha_inicio: 'y' })
    expect(next[0].tarima).toEqual({ id: 77, codigo: 'T-77', cantidad_guias: 2 })
    expect(next[0].guias).toBe(tabs[0].guias)
    expect(next[1]).toBe(tabs[1])
    expect(tabs[0].session.id).toBe('offline-1')
  })

  it('returns the same array when no tab matches', () => {
    const tabs = [{ tabId: 2, session: { id: 9 }, tarima: { id: 10 } }]
    expect(applySessionRemap(tabs, { tempSessionId: 'offline-1', sesion: { id: 1 }, tarima: { id: 2 } })).toBe(tabs)
  })
})

describe('resolveRemappedIds', () => {
  const remaps = { 'offline-1': { sessionId: 55, tarimaTempId: 'offline-t-1', tarimaId: 77 } }

  it('resolves a synced temp session and its temp tarima', () => {
    expect(resolveRemappedIds('offline-1', 'offline-t-1', remaps)).toEqual({ sessionId: 55, tarimaId: 77 })
  })
  it('keeps a tarima that is not the temp one', () => {
    expect(resolveRemappedIds('offline-1', 99, remaps)).toEqual({ sessionId: 55, tarimaId: 99 })
  })
  it('leaves unknown or real ids untouched', () => {
    expect(resolveRemappedIds('offline-2', 'offline-t-2', remaps)).toEqual({ sessionId: 'offline-2', tarimaId: 'offline-t-2' })
    expect(resolveRemappedIds(9, 10, remaps)).toEqual({ sessionId: 9, tarimaId: 10 })
    expect(resolveRemappedIds(9, 10, undefined)).toEqual({ sessionId: 9, tarimaId: 10 })
  })
})

describe('offline tab persistence', () => {
  const makeStorage = () => {
    const data = {}
    return {
      getItem: (k) => (k in data ? data[k] : null),
      setItem: (k, v) => { data[k] = String(v) },
      removeItem: (k) => { delete data[k] },
    }
  }
  const offlineTab = { tabId: 1, session: { id: 'offline-1' }, isScanning: true, scanInput: 'x' }
  const serverTab = { tabId: 2, session: { id: 7 } }

  it('saves only offline tabs with transient flags reset', () => {
    const storage = makeStorage()
    saveOfflineTabs(storage, [offlineTab, serverTab])
    const loaded = loadOfflineTabs(storage)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatchObject({ session: { id: 'offline-1' }, isScanning: false, scanInput: '' })
    expect(offlineTab.isScanning).toBe(true)
  })

  it('clears the key when no offline tab remains', () => {
    const storage = makeStorage()
    saveOfflineTabs(storage, [offlineTab])
    saveOfflineTabs(storage, [serverTab])
    expect(storage.getItem(OFFLINE_TABS_KEY)).toBeNull()
  })

  it('drops tabs already created on the server and tolerates bad json', () => {
    const storage = makeStorage()
    saveOfflineTabs(storage, [offlineTab])
    expect(loadOfflineTabs(storage, { 'offline-1': { sessionId: 9 } })).toEqual([])
    storage.setItem(OFFLINE_TABS_KEY, '{bad')
    expect(loadOfflineTabs(storage)).toEqual([])
  })
})
