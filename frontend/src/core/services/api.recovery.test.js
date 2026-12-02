import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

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

import api from './api'
import { useOfflineStore } from '../stores/offlineStore'
import {
  recordNetworkSuccess, getNetworkFailureCount, shouldProbe, probeBackend, nextProbeResult,
} from '../offline/connectionMonitor'

const rejectedHandler = () => api.interceptors.response.handlers.find((h) => h && h.rejected).rejected
const netErr = (config) => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK', config })
const failGet = (url = '/x') => rejectedHandler()(netErr({ url, method: 'get', _retriedNetwork: true })).catch(() => {})

describe('automatic offline recovery', () => {
  beforeEach(() => {
    recordNetworkSuccess()
    useOfflineStore.getState().setOnline()
  })
  afterEach(() => vi.useRealTimers())

  it('3 GET network failures go offline, keep the probe armed, and a good probe returns online', async () => {
    await failGet(); await failGet(); await failGet()
    const s = useOfflineStore.getState()
    expect(s.status).toBe('offline')
    expect(shouldProbe(s)).toBe(true)

    const result = await probeBackend('/api/', async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok' }) }))
    expect(nextProbeResult(result)).toBe(true)
    useOfflineStore.getState().setOnline()
    expect(useOfflineStore.getState().status).toBe('online')
    expect(getNetworkFailureCount()).toBe(0)
  })

  it('a failed request whose interceptor retry also failed counts once', async () => {
    vi.useFakeTimers()
    const retry = vi.spyOn(api, 'request').mockImplementation((config) => rejectedHandler()(netErr(config)))
    const p = rejectedHandler()(netErr({ url: '/y', method: 'get' })).catch(() => {})
    await vi.advanceTimersByTimeAsync(2000)
    await p
    retry.mockRestore()
    expect(getNetworkFailureCount()).toBe(1)
  })
})
