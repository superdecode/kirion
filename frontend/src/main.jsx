import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { precacheLoadedAssets } from './core/offline/assetPrecache.js'
import { bootSnapshotOwner } from './core/offline/snapshotOwner.js'
import { useAuthStore } from './core/stores/authStore.js'
import { useDeadLetterStore } from './core/stores/deadLetterStore.js'

// Polyfills for older browsers (Chrome 52-63, Android 5-7 WebView)
if (!Array.prototype.at) {
  Array.prototype.at = function at(n) {
    const idx = Math.trunc(n) || 0
    return this[idx < 0 ? this.length + idx : idx]
  }
}
if (!String.prototype.at) {
  String.prototype.at = function at(n) {
    const idx = Math.trunc(n) || 0
    const i = idx < 0 ? this.length + idx : idx
    return i >= 0 && i < this.length ? this[i] : undefined
  }
}
if (typeof ResizeObserver === 'undefined') {
  window.ResizeObserver = class ResizeObserver {
    constructor(cb) { this._cb = cb }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}
if (typeof queueMicrotask === 'undefined') {
  window.queueMicrotask = (fn) => { Promise.resolve().then(fn) }
}
if (typeof globalThis === 'undefined') {
  window.globalThis = window
}

const APP_VERSION = '2026-12-01-v23'
const APP_VERSION_KEY = 'kirion-app-version'
const EXTENSION_ASYNC_RESPONSE_ERROR =
  'A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received'

async function resetStaleClientState() {
  try {
    const isDev = import.meta.env.DEV
    // Unregistering the service worker or reloading without a network would leave the app unusable.
    if (!navigator.onLine) return
    const storedVersion = localStorage.getItem(APP_VERSION_KEY)
    if (!isDev && storedVersion === APP_VERSION) return

    let hadActiveSW = false
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations()
      hadActiveSW = regs.some((r) => r.active)
      await Promise.all(regs.map((reg) => reg.unregister().catch(() => {})))
    }

    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map((key) => caches.delete(key).catch(() => false)))
    }

    if (!isDev) {
      localStorage.setItem(APP_VERSION_KEY, APP_VERSION)
    }

    // If a SW was controlling this page, its fetch handlers are still active even
    // after unregister() — they run for the lifetime of the current page.
    // We just wiped all caches, so any SW-intercepted request that misses network
    // would get an empty response. Reload once (version is now stored, so we won't
    // loop) to boot on a clean page with no active SW.
    if (hadActiveSW && !isDev) {
      window.location.reload()
    }
  } catch {
    // Ignore cache cleanup errors and continue booting.
  }
}

async function registerServiceWorker() {
  try {
    // Never register SW in dev — it would cache Vite's hashed chunks and cause
    // "multiple React copies" errors when chunk hashes change between restarts.
    if (import.meta.env.DEV) return
    if (!('serviceWorker' in navigator)) return
    const reg = await navigator.serviceWorker.register(`/sw.js?v=${APP_VERSION}`, {
      updateViaCache: 'none',
    })
    await reg.update().catch(() => {})
    // Tell the worker which built assets this page loaded so an offline reload can boot.
    await precacheLoadedAssets(navigator.serviceWorker.ready).catch(() => {})
  } catch {
    // Sw registration is best-effort.
  }
}

function suppressKnownBrowserNoise() {
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    const message =
      typeof reason === 'string'
        ? reason
        : reason instanceof Error
          ? reason.message
          : ''

    // Browser extensions can inject this rejection into the page. Ignore only
    // this exact noise so real application promise failures still surface.
    if (message.includes(EXTENSION_ASYNC_RESPONSE_ERROR)) {
      event.preventDefault()
    }
  })
}

// Boot React only after stale-state cleanup finishes.
// If cleanup triggers a reload (had a live SW), render never runs on this
// page instance — the reloaded page boots fresh with no active SW.
void resetStaleClientState().finally(() => {
  suppressKnownBrowserNoise()
  // Stamp the stored snapshots with the persisted user so they are never left unowned.
  void bootSnapshotOwner(useAuthStore.getState().user)
  void useDeadLetterStore.getState().load()
  void registerServiceWorker()
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
})
