import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.hoisted(() => {
  const mem = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)) },
      removeItem: (k) => { mem.delete(k) },
    },
  })
})

const cb = vi.hoisted(() => ({ unauthorized: null }))
vi.mock('../services/api.js', () => ({
  default: { get: vi.fn(), post: vi.fn(), defaults: { headers: { common: {} } } },
  setBackendStatusCallback: vi.fn(),
  setUnauthorizedCallback: (fn) => { cb.unauthorized = fn },
  setGetTokenCallback: vi.fn(),
}))

import api from '../services/api.js'
import { useAuthStore } from './authStore'
import { kvGet, kvSet } from '../offline/kvStore.js'
import { readSnapshotOwner } from '../offline/snapshotOwner.js'
import { setPendingOwnItemsProbe } from '../offline/currentOwner.js'

const flush = () => new Promise((r) => setTimeout(r, 20))

describe('authStore and snapshots', () => {
  beforeEach(async () => {
    globalThis.window = { location: { hostname: 'acme.localhost', pathname: '/' } }
    await kvSet('snap:x', { data: 1 })
    useAuthStore.setState({ user: { id: 1 }, token: 't', isAuthenticated: true })
  })

  it('the unauthorized callback clears snapshots', async () => {
    cb.unauthorized()
    await flush()
    expect(await kvGet('snap:x')).toBeUndefined()
  })

  it('refreshUser 401 clears snapshots', async () => {
    api.get.mockRejectedValue({ response: { status: 401 } })
    await useAuthStore.getState().refreshUser()
    expect(await kvGet('snap:x')).toBeUndefined()
    expect(useAuthStore.getState().isAuthenticated).toBe(false)
  })

  it('refreshUser with a network error keeps snapshots', async () => {
    api.get.mockRejectedValue({})
    await useAuthStore.getState().refreshUser()
    expect(await kvGet('snap:x')).toEqual({ data: 1 })
  })

  it('login as a different user clears snapshots and stamps the new owner', async () => {
    await kvSet('snap-owner', { tenantId: 'acme', userId: 1 })
    api.post.mockResolvedValue({ data: { token: 'n', user: { id: 2, slug: 'acme' } } })
    const res = await useAuthStore.getState().login('b@x.com', 'pw')
    expect(res.success).toBe(true)
    expect(await kvGet('snap:x')).toBeUndefined()
    expect(await readSnapshotOwner()).toEqual({ tenantId: 'acme', userId: 2 })
  })

  it('login as the same user keeps snapshots', async () => {
    await kvSet('snap-owner', { tenantId: 'acme', userId: 1 })
    api.post.mockResolvedValue({ data: { token: 'n', user: { id: 1, slug: 'acme' } } })
    await useAuthStore.getState().login('a@x.com', 'pw')
    expect(await kvGet('snap:x')).toEqual({ data: 1 })
  })

  it('a 401 keeps snapshots while the current owner still has pending items', async () => {
    useAuthStore.setState({ user: { id: 1, slug: 'acme' }, token: 't', isAuthenticated: true })
    setPendingOwnItemsProbe((o) => o?.userId === 1)
    cb.unauthorized()
    await flush()
    expect(await kvGet('snap:x')).toEqual({ data: 1 })
    expect(useAuthStore.getState().isAuthenticated).toBe(false)
    setPendingOwnItemsProbe(null)
  })

  it('refreshUser 401 keeps snapshots while the owner has pending items', async () => {
    useAuthStore.setState({ user: { id: 1, slug: 'acme' }, token: 't', isAuthenticated: true })
    setPendingOwnItemsProbe(() => true)
    api.get.mockRejectedValue({ response: { status: 401 } })
    await useAuthStore.getState().refreshUser()
    expect(await kvGet('snap:x')).toEqual({ data: 1 })
    setPendingOwnItemsProbe(null)
  })

  it('a 401 keeps the temp folio snapshots even when it does clear', async () => {
    await kvSet('snap:despacho:folio:offline-f-1', { data: 1 })
    cb.unauthorized()
    await flush()
    expect(await kvGet('snap:x')).toBeUndefined()
    expect(await kvGet('snap:despacho:folio:offline-f-1')).toEqual({ data: 1 })
  })

  it('explicit logout clears everything except the temp folio keys', async () => {
    await kvSet('snap:despacho:folio:offline-f-2', { data: 1 })
    setPendingOwnItemsProbe(() => true)
    api.post.mockResolvedValue({})
    await useAuthStore.getState().logout()
    expect(await kvGet('snap:x')).toBeUndefined()
    expect(await kvGet('snap:despacho:folio:offline-f-2')).toEqual({ data: 1 })
    setPendingOwnItemsProbe(null)
  })

  it('setTokenFromUrl merges the JWT tenant claims into the /auth/me user', async () => {
    const claims = { id: 4, tenant_id: 'uuid-1', slug: 'acme', rol_id: 2 }
    const token = `h.${Buffer.from(JSON.stringify(claims)).toString('base64')}.s`
    let resolveMe
    api.get.mockReturnValue(new Promise((r) => { resolveMe = r }))
    globalThis.window.history = { replaceState: () => {} }
    useAuthStore.getState().setTokenFromUrl(token)
    expect(useAuthStore.getState().user).toMatchObject({ id: 4, slug: 'acme', tenant_id: 'uuid-1' })
    resolveMe({ data: { id: 4, email: 'a@x.com', enabledModules: [] } })
    await flush()
    expect(useAuthStore.getState().user).toMatchObject({ id: 4, email: 'a@x.com', slug: 'acme', tenant_id: 'uuid-1' })
  })
})
