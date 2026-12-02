import { describe, it, expect } from 'vitest'
import { loadOfflineTabs, dropRejectedTabs, dropRemappedTabs, canCloseOfflineTabLocally, isRejectedSession, OFFLINE_TABS_KEY } from './offlineSession'

const tab = (id) => ({ session: { id } })
const storage = (tabs) => ({ getItem: () => JSON.stringify(tabs), setItem() {}, removeItem() {} })

describe('rejected and remapped offline tabs', () => {
  it('loadOfflineTabs drops rejected sessions', () => {
    const tabs = loadOfflineTabs(storage([tab('offline-1'), tab('offline-2')]), {}, { 'offline-1': 'MAX_ACTIVE_SESSIONS' })
    expect(tabs.map((x) => x.session.id)).toEqual(['offline-2'])
    expect(OFFLINE_TABS_KEY).toBeTruthy()
  })

  it('dropRejectedTabs keeps identity when nothing matches', () => {
    const tabs = [tab('offline-1')]
    expect(dropRejectedTabs(tabs, {})).toBe(tabs)
    expect(dropRejectedTabs(tabs, { 'offline-1': 'x' })).toEqual([])
  })

  it('dropRemappedTabs removes only offline tabs already remapped (restore race)', () => {
    const tabs = [tab('offline-1'), tab(12), tab('offline-3')]
    expect(dropRemappedTabs(tabs, { 'offline-1': { sessionId: 12 } }).map((x) => x.session.id)).toEqual([12, 'offline-3'])
  })

  it('canCloseOfflineTabLocally when rejected or create no longer queued', () => {
    const queue = [{ kind: 'create_session', tempSessionId: 'offline-1' }]
    expect(canCloseOfflineTabLocally(queue, 'offline-1', {})).toBe(false)
    expect(canCloseOfflineTabLocally(queue, 'offline-1', { 'offline-1': 'x' })).toBe(true)
    expect(canCloseOfflineTabLocally([], 'offline-1', {})).toBe(true)
  })

  it('isRejectedSession reads the store map', () => {
    expect(isRejectedSession({ rejectedSessions: { a: 'x' } }, 'a')).toBe(true)
    expect(isRejectedSession({}, 'a')).toBe(false)
  })
})
