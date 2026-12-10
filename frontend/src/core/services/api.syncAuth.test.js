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

vi.mock('./errorTelemetry', () => ({ captureApiError: vi.fn() }))

import api, { setUnauthorizedCallback } from './api'
import { useOfflineStore } from '../stores/offlineStore'

const run401 = () => {
  const { rejected } = api.interceptors.response.handlers.find((h) => h && h.rejected)
  return rejected({ response: { status: 401, headers: {} }, config: { url: '/DropScan/sessions/1/scan' } }).catch(() => {})
}

describe('401 handler during a sync', () => {
  let replaceState
  let onUnauthorized

  beforeEach(() => {
    replaceState = vi.fn()
    onUnauthorized = vi.fn()
    globalThis.PopStateEvent = class {}
    globalThis.window = { location: { pathname: '/dropscan' }, history: { replaceState }, dispatchEvent: vi.fn() }
    localStorage.setItem('wms-auth', 'token')
    setUnauthorizedCallback(onUnauthorized)
  })

  it('does not log out or redirect while syncing', async () => {
    useOfflineStore.setState({ syncing: true })
    await run401()
    expect(onUnauthorized).not.toHaveBeenCalled()
    expect(replaceState).not.toHaveBeenCalled()
    expect(localStorage.getItem('wms-auth')).toBe('token')
  })

  it('does not log out when an operator PIN is wrong (401 PIN_INCORRECTO)', async () => {
    useOfflineStore.setState({ syncing: false })
    const { rejected } = api.interceptors.response.handlers.find((h) => h && h.rejected)
    await rejected({
      response: { status: 401, headers: {}, data: { error: 'PIN_INCORRECTO' } },
      config: { url: '/DropScan/operadores/validar-pin' },
    }).catch(() => {})
    expect(onUnauthorized).not.toHaveBeenCalled()
    expect(replaceState).not.toHaveBeenCalled()
    expect(localStorage.getItem('wms-auth')).toBe('token')
  })

  it('still logs out and redirects when no sync is running', async () => {
    useOfflineStore.setState({ syncing: false })
    await run401()
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    expect(replaceState).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('wms-auth')).toBeNull()
    const trace = JSON.parse(localStorage.getItem('wms-last-forced-logout'))
    expect(trace.url).toBe('/DropScan/sessions/1/scan')
    expect(trace.page).toBe('/dropscan')
  })
})
