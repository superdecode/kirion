import { useEffect } from 'react'
import { useOfflineStore } from '../stores/offlineStore'
import api from '../services/api'
import {
  PROBE_INTERVAL_MS, UNSTABLE_REASON, probeBackend, nextProbeResult, recordNetworkSuccess,
} from '../offline/connectionMonitor'

/**
 * Listens to browser online/offline events and keeps offlineStore in sync.
 * When the app went offline because of repeated network failures (the browser
 * still reports online), it probes the backend every 10 s to come back.
 * Mount once at app root level.
 */
export function useOnlineStatus() {
  const setOnline = useOfflineStore((s) => s.setOnline)
  const setOffline = useOfflineStore((s) => s.setOffline)
  const unstableOffline = useOfflineStore(
    (s) => s.status === 'offline' && !s.manualOffline && s.lastConnectionIssue === UNSTABLE_REASON,
  )

  useEffect(() => {
    const handleOnline = () => {
      if (useOfflineStore.getState().manualOffline) return
      setOnline()
    }
    const handleOffline = () => setOffline('browser_offline')
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [setOnline, setOffline])

  useEffect(() => {
    if (!unstableOffline) return undefined
    let cancelled = false
    const timer = setInterval(async () => {
      const result = await probeBackend(api.defaults.baseURL)
      if (cancelled || !nextProbeResult(result)) return
      const s = useOfflineStore.getState()
      if (s.manualOffline || s.lastConnectionIssue !== UNSTABLE_REASON) return
      recordNetworkSuccess()
      setOnline()
    }, PROBE_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [unstableOffline, setOnline])
}
