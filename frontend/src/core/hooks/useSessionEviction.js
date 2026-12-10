import { useCallback, useEffect, useRef, useState } from 'react'
import api from '../services/api'
import { useAuthStore } from '../stores/authStore'
import { useOfflineStore } from '../stores/offlineStore'
import { syncOfflineQueue, syncModuleQueue } from '../services/offlineSync'
import { syncSurtidoPendingQueue } from '../../modules/Surtido/services/surtidoSync'
import { countPendingWork, downloadPendingWork } from '../services/pendingWork'
import {
  FLUSH_TIMEOUT_MS, HELD_RETRY_MS, REPLACED_NOTICE_KEY, decideAtDeadline, formatCountdown, nextDeadline,
  pollDelayMs, secondsRemaining, shouldShowSharedNotice, SHARED_NOTICE_CHECK_MS,
  SHARED_COUNT_KEY, sharedLockSeconds,
} from '../services/sessionEviction'

function readShownCount() {
  try { return Number(localStorage.getItem(SHARED_COUNT_KEY)) || 0 } catch { return 0 }
}

function writeShownCount(n) {
  try { localStorage.setItem(SHARED_COUNT_KEY, String(n)) } catch { /* ignore */ }
}

async function flushQueues() {
  const work = Promise.allSettled([syncOfflineQueue(), syncModuleQueue(), syncSurtidoPendingQueue()])
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, FLUSH_TIMEOUT_MS))])
}

async function signOut() {
  try { localStorage.setItem(REPLACED_NOTICE_KEY, String(Date.now())) } catch { /* ignore */ }
  await useAuthStore.getState().logout()
}

/**
 * Heartbeat for the single-session policy. When the server says this account was opened
 * on another device it shows a countdown and sends the offline queue while the token is
 * still valid. At zero it signs out only if nothing is left to send; otherwise it HOLDS
 * the sign-out (no connection, server failing) so the user can export the pending data.
 */
export function useSessionEviction() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  const offlineStatus = useOfflineStore((s) => s.status)
  const [deadline, setDeadline] = useState(null)
  const [secondsLeft, setSecondsLeft] = useState(null)
  const [held, setHeld] = useState(false)
  const [pending, setPending] = useState(0)
  const [busy, setBusy] = useState(false)
  const [noticeVisible, setNoticeVisible] = useState(false)
  const sharedRef = useRef(false)
  const noticeVisibleRef = useRef(false)
  const lastDismissedRef = useRef(0)
  const lastActivityRef = useRef(0)
  const [notice, setNotice] = useState({ lockSeconds: 0, shownAt: 0 })
  const deadlineRef = useRef(null)
  const flushedRef = useRef(false)
  const busyRef = useRef(false)

  const applyDeadline = useCallback((next) => {
    deadlineRef.current = next
    setDeadline(next)
    setSecondsLeft(next == null ? null : secondsRemaining(next, Date.now()))
  }, [])

  // Try to send everything; sign out if nothing is left, otherwise hold.
  const attemptFinish = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      try { await flushQueues() } catch { /* counted below */ }
      const left = countPendingWork()
      setPending(left)
      if (decideAtDeadline({ pending: left }) === 'logout') await signOut()
      else setHeld(true)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])

  const check = useCallback(async () => {
    if (document.hidden || !navigator.onLine || busyRef.current) return
    try {
      const { data } = await api.get('/auth/session-status', { timeout: 15000 })
      sharedRef.current = Boolean(data?.shared)
      const next = nextDeadline(deadlineRef.current, data, Date.now())
      applyDeadline(next)
      if (next != null && !flushedRef.current) {
        flushedRef.current = true
        flushQueues().catch(() => {})
      }
      if (next == null) { flushedRef.current = false; setHeld(false) }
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

  // Non-blocking reminder for shared accounts: shows at once, then again every 2 minutes.
  useEffect(() => {
    if (!isAuthenticated) return undefined
    const id = setInterval(() => {
      if (!sharedRef.current && noticeVisibleRef.current) {
        noticeVisibleRef.current = false
        setNoticeVisible(false)
      } else if (!sharedRef.current) {
        writeShownCount(0) // no longer shared: the next reminder starts at the shortest lock
      } else if (shouldShowSharedNotice({
        shared: sharedRef.current, visible: noticeVisibleRef.current,
        lastDismissedAt: lastDismissedRef.current, now: Date.now(), lastActivityAt: lastActivityRef.current,
      })) {
        const timesShown = readShownCount() + 1
        writeShownCount(timesShown)
        setNotice({ lockSeconds: sharedLockSeconds(timesShown), shownAt: Date.now() })
        noticeVisibleRef.current = true
        setNoticeVisible(true)
      }
    }, SHARED_NOTICE_CHECK_MS)
    return () => clearInterval(id)
  }, [isAuthenticated])

  // Any key (a scanner types like a keyboard), tap or click counts as "working".
  useEffect(() => {
    if (!isAuthenticated) return undefined
    const mark = () => { lastActivityRef.current = Date.now() }
    const events = ['keydown', 'pointerdown', 'touchstart']
    events.forEach((e) => window.addEventListener(e, mark, { capture: true, passive: true }))
    return () => events.forEach((e) => window.removeEventListener(e, mark, { capture: true }))
  }, [isAuthenticated])

  const dismissNotice = useCallback(() => {
    lastDismissedRef.current = Date.now()
    noticeVisibleRef.current = false
    setNoticeVisible(false)
  }, [])

  // Countdown. While held the deadline has passed, so only the pending count refreshes.
  useEffect(() => {
    if (deadline == null || held) return undefined
    const tick = () => {
      const left = secondsRemaining(deadline, Date.now())
      setSecondsLeft(left)
      setPending(countPendingWork())
      if (left <= 0) attemptFinish()
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [deadline, held, attemptFinish])

  // Held: keep retrying; the moment the queue is empty the sign-out proceeds.
  useEffect(() => {
    if (!held) return undefined
    const id = setInterval(() => { if (navigator.onLine) attemptFinish() }, HELD_RETRY_MS)
    return () => clearInterval(id)
  }, [held, attemptFinish])

  return {
    active: deadline != null || held,
    noticeVisible,
    notice,
    dismissNotice,
    held,
    busy,
    pending,
    offline: offlineStatus === 'offline' || (typeof navigator !== 'undefined' && !navigator.onLine),
    label: formatCountdown(secondsLeft ?? 0),
    retry: attemptFinish,
    exportPending: downloadPendingWork,
    signOutNow: signOut,
  }
}
