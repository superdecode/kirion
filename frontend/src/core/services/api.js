import axios from 'axios'
import { useOfflineStore } from '../stores/offlineStore'
import { captureApiError } from './errorTelemetry'
import { recordNetworkFailure, recordNetworkSuccess, UNSTABLE_REASON } from '../offline/connectionMonitor'

function buildSameOriginApiUrl(pathname = '/api') {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`
  return normalizedPath.endsWith('/') ? normalizedPath : `${normalizedPath}/`
}

function resolveApiBaseUrl() {
  const configured = (import.meta.env.VITE_API_URL || '').trim()
  let baseUrl = ''

  if (!configured) {
    baseUrl = buildSameOriginApiUrl('/api')
  } else if (/^https?:\/\//i.test(configured)) {
    try {
      const url = new URL(configured)
      const isLocalApi = ['localhost', '127.0.0.1', '0.0.0.0'].includes(url.hostname)
      const isLocalPage = ['localhost', '127.0.0.1', '0.0.0.0'].includes(window.location.hostname)
      // In local development, route API traffic through the app origin so Vite's
      // proxy handles the backend hop and the browser avoids direct localhost calls.
      baseUrl = isLocalApi && isLocalPage ? buildSameOriginApiUrl('/api') : (
        isLocalApi && !isLocalPage ? buildSameOriginApiUrl('/api') : configured
      )
    } catch {
      baseUrl = buildSameOriginApiUrl('/api')
    }
  } else {
    baseUrl = buildSameOriginApiUrl(configured)
  }

  // Ensure trailing slash for Axios baseURL consistency
  return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
}

const api = axios.create({
  baseURL: resolveApiBaseUrl(),
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
})

// Track whether we're already handling a 401 redirect to prevent loops
let isHandling401 = false
let backendUnavailableUntil = 0
const BACKEND_COOLDOWN_MS = 8000

// Per-endpoint 429 cooldown: key = url prefix, value = timestamp when cooldown expires
const rateLimitCooldowns = new Map()
const RATE_LIMIT_COOLDOWN_MS = 30000

function parseRetryAfterMs(value) {
  if (!value) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000

  const retryAt = Date.parse(value)
  if (!Number.isNaN(retryAt)) return Math.max(retryAt - Date.now(), 0)

  return null
}

// Callback registered by authStore to sync backendOnline Zustand state.
// Using a callback avoids circular imports (authStore imports api.js).
let _onBackendStatus = null
export function setBackendStatusCallback(cb) {
  _onBackendStatus = cb
}

let _onUnauthorized = null
export function setUnauthorizedCallback(cb) {
  _onUnauthorized = cb
}

// Returns the current auth token without importing authStore (would be circular).
// Registered by authStore at startup.
let _getToken = null
export function setGetTokenCallback(cb) {
  _getToken = cb
}

function isProtectedAuthRequest(config) {
  const url = String(config?.url || '')
  return url.includes('/auth/login') || url.includes('/auth/logout')
}

function shouldSkipBackendCooldown(config) {
  const method = String(config?.method || 'get').toLowerCase()
  if (method !== 'get') return true
  return isProtectedAuthRequest(config)
}

// Request interceptor - attach token and check cooldowns
api.interceptors.request.use((config) => {
  if (!shouldSkipBackendCooldown(config) && Date.now() < backendUnavailableUntil) {
    const error = new Error('Backend temporarily unavailable')
    error.code = 'ERR_BACKEND_UNAVAILABLE'
    error.config = config
    return Promise.reject(error)
  }

  // Block GET requests to rate-limited endpoints during cooldown
  const method = String(config?.method || 'get').toLowerCase()
  if (method === 'get' && config.url) {
    const urlKey = String(config.url).split('?')[0]
    const cooldownUntil = rateLimitCooldowns.get(urlKey)
    if (cooldownUntil && Date.now() < cooldownUntil) {
      const error = new Error('Rate limit cooldown active')
      error.code = 'ERR_RATE_LIMITED'
      error.config = config
      return Promise.reject(error)
    }
  }

  // If url is absolute, don't touch it. 
  // If it's relative, ensure it DOES NOT start with / to avoid Axios overriding baseURL path
  if (typeof config.url === 'string' && config.url && !/^https?:\/\//i.test(config.url)) {
    config.url = config.url.startsWith('/') ? config.url.slice(1) : config.url
  }
  const token = _getToken?.()
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// Response interceptor - handle 401 gracefully
api.interceptors.response.use(
  (response) => {
    // First success after an outage — notify store
    if (backendUnavailableUntil > 0) {
      backendUnavailableUntil = 0
      _onBackendStatus?.(true)
    }
    recordNetworkSuccess()
    useOfflineStore.getState().clearConnectionIssue()
    return response
  },
  async (error) => {
    // ECONNABORTED = axios request timeout (response took too long).
    // This means the server is slow, not necessarily down — don't blackout all queries.
    const isAxiosTimeout = error.code === 'ECONNABORTED'
    const isNetworkFailure = !error.response && !isAxiosTimeout && (
      error.code === 'ERR_NETWORK' ||
      error.code === 'ECONNREFUSED' ||
      /Network Error/i.test(error.message || '')
    )
    const isServiceUnavailable = [502, 503, 504].includes(error.response?.status)

    // Report telemetry once, after any auto-retry below has had a chance to silently
    // recover the request — a 503/network blip that the retry fixes isn't a failure
    // worth capturing, and reporting it immediately (before the retry even runs) only
    // piles more requests onto a backend that's already struggling during an outage.
    let errorToReport = error
    // The interceptor run of a failed retry already counted that failure.
    let retryAlreadyCounted = false

    // Auto-retry once on 503 (transient DB pool exhaustion) before declaring backend down.
    // Only retry GET requests and only if this is the first attempt.
    const method = String(error.config?.method || 'get').toLowerCase()
    if (error.response?.status === 503 && method === 'get' && !error.config?._retried503) {
      error.config._retried503 = true
      await new Promise(r => setTimeout(r, 1500))
      try {
        return await api.request(error.config)
      } catch (retryErr) {
        // If retry also fails, fall through to normal error handling below
        retryErr._retried503 = true
        retryAlreadyCounted = true
        errorToReport = retryErr
      }
    }

    // Auto-retry once on transient network failure (wifi roaming/AP handoff producing
    // net::ERR_NETWORK_CHANGED, or a momentary DNS miss producing net::ERR_NAME_NOT_RESOLVED).
    // These surface to axios as isNetworkFailure with no response at all. Only GET requests,
    // only the first attempt — a real outage will still fail the retry and fall through below.
    if (isNetworkFailure && method === 'get' && !error.config?._retriedNetwork) {
      error.config._retriedNetwork = true
      await new Promise(r => setTimeout(r, 1200))
      try {
        return await api.request(error.config)
      } catch (retryErr) {
        retryErr._retriedNetwork = true
        retryAlreadyCounted = true
        errorToReport = retryErr
      }
    }

    captureApiError(errorToReport)

    // A server answer proves the link works; only answer-less failures count toward "unstable".
    if (error.response) {
      recordNetworkSuccess()
    } else if (isNetworkFailure && !retryAlreadyCounted && recordNetworkFailure() && useOfflineStore.getState().status === 'online') {
      useOfflineStore.getState().setOffline(UNSTABLE_REASON)
    }

    if ((isNetworkFailure || isServiceUnavailable) && !shouldSkipBackendCooldown(error.config)) {
      backendUnavailableUntil = Date.now() + BACKEND_COOLDOWN_MS
      _onBackendStatus?.(false)
      useOfflineStore.getState().setConnectionDegraded(
        isNetworkFailure ? 'network_failure' : 'server_unavailable'
      )
    }

    // 429: set a per-endpoint cooldown so subsequent GET requests are blocked immediately
    if (error.response?.status === 429 && error.config?.url) {
      const urlKey = String(error.config.url).split('?')[0]
      const retryAfterMs = parseRetryAfterMs(error.response.headers?.['retry-after'])
      const cooldownMs = retryAfterMs ?? RATE_LIMIT_COOLDOWN_MS
      rateLimitCooldowns.set(urlKey, Date.now() + cooldownMs)
      // Auto-clear after cooldown so the endpoint becomes usable again
      setTimeout(() => rateLimitCooldowns.delete(urlKey), cooldownMs)
    }

    if (error.response?.status === 401) {
      const isLoginRequest = error.config?.url?.includes('/auth/login')
      // /auth/me 401 means the session expired during a background poll — logout but don't
      // redirect to login if the user is already navigating away (handled by isHandling401).
      const isAuthMeRequest = error.config?.url?.includes('/auth/me')
      // A wrong operator PIN also answers 401, but it says nothing about the user's
      // session: the PIN modal shows its own error. Logging out here kicked the whole
      // session out right when a new scan started.
      const isOperatorPinRequest = error.config?.url?.includes('/operadores/validar-pin')

      // A 401 during an offline sync must not log the user out: the sync stops and
      // keeps the queue, and the next sync retries once the session is valid.
      const isSyncRunning = useOfflineStore.getState().syncing === true

      if (!isLoginRequest && !isAuthMeRequest && !isOperatorPinRequest && !isSyncRunning && !isHandling401) {
        isHandling401 = true

        // Leave a trace of what ended the session: the telemetry endpoint needs the very
        // token that just failed, so the record stays in this browser, readable from
        // localStorage key 'wms-last-forced-logout' after the redirect to /login.
        try {
          localStorage.setItem('wms-last-forced-logout', JSON.stringify({
            at: new Date().toISOString(),
            method: String(error.config?.method || '').toUpperCase(),
            url: String(error.config?.url || ''),
            message: error.response?.data?.error || null,
            code: error.response?.data?.code || null,
            page: window.location.pathname,
          }))
        } catch { /* storage unavailable: logging must never block the logout */ }

        _onUnauthorized?.()

        // Clear auth state via localStorage as a fallback
        localStorage.removeItem('wms-auth')

        // Use soft redirect instead of hard reload to prevent login loops.
        // Skip redirect on super-admin paths — those have their own auth flow.
        const currentPath = window.location.pathname
        const isOnPublicOrAdminPath = currentPath === '/login' || currentPath.startsWith('/super-admin')
        if (!isOnPublicOrAdminPath) {
          window.history.replaceState(null, '', '/login')
          // Dispatch a popstate so React Router picks up the change
          window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
        }

        // Reset guard after 2 seconds to allow future redirects if needed
        setTimeout(() => { isHandling401 = false }, 2000)
      }
    }
    return Promise.reject(error)
  }
)

export default api
