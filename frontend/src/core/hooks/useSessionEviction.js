import { useCallback, useEffect, useRef, useState } from 'react'
import api from '../services/api'
import { useAuthStore } from '../stores/authStore'
import { syncOfflineQueue, syncModuleQueue } from '../services/offlineSync'
import { syncSurtidoPendingQueue } from '../../modules/Surtido/services/surtidoSync'
import {
  FLUSH_TIMEOUT_MS, REPLACED_NOTICE_KEY, formatCountdown, nextDeadline, pollDelayMs, secondsRemaining,
} from '../services/sessionEviction'

async function flushQueues() {
  const work = Promise.allSettled([syncOfflineQueue(), syncModuleQueue(), syncSurtidoPendingQueue()])
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, FLUSH_TIMEOUT_MS))])
}

/**
 * Heartbeat for the single-session policy. When the server says this account was opened
 * on another device, shows a countdown, sends the offline queue while the token is still
 * valid, and signs out when it reaches zero.
 */
export function useSessionEviction() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  const [deadline, setDeadline] = useState(null)
  const [secondsLeft, setSecondsLeft] = useState(null)
  const deadlineRef = useRef(null)
  const flushedRef = useRef(false)
  const finishingRef = useRef(false)

  const finish = useCallback(async () => {
    if (finishingRef.current) return
    finishingRef.current = true
    try { await flushQueues() } catch { /* the queue stays stored for the next login */ }
    try { localStorage.setItem(REPLACED_NOTICE_KEY, String(Date.now())) } catch { /* ignore */ }
    await useAuthStore.getState().logout()
  }, [])

  const applyDeadline = useCallback((next) => {
    deadlineRef.current = next
    setDeadline(next)
    setSecondsLeft(next == null ? null : secondsRemaining(next, Date.now()))
  }, [])

  const check = useCallback(async () => {
    if (document.hidden || !navigator.onLine || finishingRef.current) return
    try {
      const { data } = await api.get('/auth/session-status', { timeout: 15000 })
      const next = nextDeadline(deadlineRef.current, data, Date.now())
      applyDeadline(next)
      if (next != null && !flushedRef.current) {
        flushedRef.current = true
        flushQueues().catch(() => {})
      }
      if (next == null) flushedRef.current = false
    } catch {
      // Offline or a hiccup: the next poll decides. 401 is handled globally.
    }
  }, [applyDeadline])

  useEffect(() => {
    if (!isAuthenticated) return undefined
    let timer
    const loop = async () => {
      await check()
      timer = setTimeout(loop, pollDelayMs(deadlineRef.current != null))
    }
    timer = setTimeout(loop, 5000)
    const onVisible = () => { if (!document.hidden) check() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [isAuthenticated, check])

  useEffect(() => {
    if (deadline == null) return undefined
    const tick = () => {
      const left = secondsRemaining(deadline, Date.now())
      setSecondsLeft(left)
      if (left <= 0) finish()
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [deadline, finish])

  return { active: deadline != null, secondsLeft, label: formatCountdown(secondsLeft ?? 0), finishNow: finish }
}
