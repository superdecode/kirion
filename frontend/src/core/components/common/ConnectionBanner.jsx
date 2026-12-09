import { useEffect, useCallback, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { CloudOff, RefreshCw, AlertCircle, PlugZap, WifiOff } from 'lucide-react'
import { useOfflineStore } from '../../stores/offlineStore'
import { useToastStore } from '../../stores/toastStore'
import { syncOfflineQueue, syncModuleQueue } from '../../services/offlineSync'
import { syncSurtidoPendingQueue, listSessionConflicts } from '../../../modules/Surtido/services/surtidoSync'
import SurtidoConflictNotice from './SurtidoConflictNotice'
import { useSurtidoStore } from '../../../modules/Surtido/stores/surtidoStore'
import { useI18nStore } from '../../stores/i18nStore'
import PendingItemsModal from './PendingItemsModal'
import { usePendingItems } from '../../hooks/usePendingItems'

export default function ConnectionBanner() {
  const { t } = useI18nStore()
  const status = useOfflineStore((s) => s.status)
  const quality = useOfflineStore((s) => s.quality)
  const manualOffline = useOfflineStore((s) => s.manualOffline)
  const dropScanLen = useOfflineStore((s) => s.queue.length)
  const moduleLen = useOfflineStore((s) => s.moduleQueue.length)
  // Surtido's validation queue (scans, manual entries, ubicacion updates, offline
  // sessions) lives in its own store, not the generic module queue — surfaced here
  // too so the banner's pending count and auto-sync cover it, not just while
  // Validacion.jsx itself happens to be mounted (see surtidoSync.js).
  const surtidoLen = useSurtidoStore((s) => s.pendingSync.length)
  const queueLen = dropScanLen + moduleLen + surtidoLen
  const syncing = useOfflineStore((s) => s.syncing)
  const syncError = useOfflineStore((s) => s.lastSyncError)
  const degraded = status === 'online' && quality === 'degraded'
  // The server answered 502/503/504: it is saturated, not the operator's network.
  const connectionIssue = useOfflineStore((s) => s.lastConnectionIssue)
  const serverBusy = degraded && connectionIssue === 'server_unavailable'
  // Rejected (dead letter) and other-user items must stay reachable until the user decides.
  const { total: attentionCount } = usePendingItems()
  const [pendingOpen, setPendingOpen] = useState(false)

  const handleSync = useCallback(async () => {
    const [r1, r2, r3] = await Promise.all([syncOfflineQueue(), syncModuleQueue(), syncSurtidoPendingQueue()])
    const totalSynced = r1.synced + r2.synced + r3.synced
    const totalFailed = r1.failed + r2.failed
    if (totalSynced > 0) {
      useToastStore.getState().success(`${totalSynced} ${t('inventario.escaneo.scans_label')}`)
    }
    if (totalFailed > 0) {
      useToastStore.getState().error(`${totalFailed} ${t('inventario.escaneo.scans_label')} - ${t('toast.error')}`)
    }
    // Named reasons (rejected folio, dead session, ...) so the operator knows what was dropped
    const named = [...(r1.errors || []), ...(r2.errors || [])]
    if (named.length > 0) {
      const extra = named.length > 3 ? ` (+${named.length - 3})` : ''
      useToastStore.getState().error(`${named.slice(0, 3).join(' | ')}${extra}`)
    }
    // Distinct from totalFailed: these items were not merely retried, they were
    // permanently rejected (e.g. the session they belonged to was closed in the
    // meantime) and are gone from the queue for good — must never pass silently.
    if (r3.rejected > 0) {
      useToastStore.getState().error(t('connection.surtidoRejected').replace('{count}', String(r3.rejected)))
    }
    if (r3.conflicts > 0) {
      const [first] = listSessionConflicts()
      useToastStore.getState().error(
        t('surtido.conflict.toast')
          .replace('{order}', first?.order || '')
          .replace('{operator}', first?.operator || t('surtido.conflict.someone'))
      )
    }
    if (r3.degraded > 0) {
      useToastStore.getState().warning(t('surtido.validacion.pendingSyncDegraded').replace('{count}', String(r3.degraded)))
    }
  }, [t])

  // Auto-sync only when connectivity is restored, not on every queue/syncing state change.
  // Reading the store imperatively here avoids re-triggering on each dequeue during an
  // active sync, which would create an immediate-retry loop when sync ends with failures.
  useEffect(() => {
    if (status !== 'online') return
    const { queue, moduleQueue, syncing: isSyncing } = useOfflineStore.getState()
    const surtidoPending = useSurtidoStore.getState().pendingSync.length
    if ((queue.length > 0 || moduleQueue.length > 0 || surtidoPending > 0) && !isSyncing) {
      handleSync()
    }
  }, [status, handleSync])

  // A DropScan session created offline got its real id: scans queued under the
  // temp id were rewritten, so replay the module queue once more.
  useEffect(() => {
    const onRemap = () => {
      const s = useOfflineStore.getState()
      if (s.status === 'online' && !s.syncing && s.moduleQueue.length > 0) syncModuleQueue()
    }
    window.addEventListener('dropscan:session-remap', onRemap)
    return () => window.removeEventListener('dropscan:session-remap', onRemap)
  }, [])

  const showBanner = status === 'offline' || degraded || queueLen > 0 || syncError || attentionCount > 0

  return (
    <>
    <AnimatePresence>
      {showBanner && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.25 }}
          className="overflow-hidden"
        >
          <div className={`flex items-center gap-2 px-3 py-1.5 text-xs font-semibold ${
            status === 'offline'
              ? 'bg-red-900 text-white'
              : degraded || syncError || (attentionCount > 0 && queueLen === 0)
                ? 'bg-amber-100 text-amber-900 border-b border-amber-200'
                : 'bg-emerald-700 text-white'
          }`}>
            {status === 'offline' ? (
              <CloudOff className="w-3.5 h-3.5 shrink-0 animate-pulse" />
            ) : degraded ? (
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
            ) : syncError || (attentionCount > 0 && queueLen === 0) ? (
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <PlugZap className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate flex-1 min-w-0" title={syncError || undefined}>
              {status === 'offline'
                ? (manualOffline ? t('connection.manualOffline') : t('connection.offline'))
                : serverBusy ? t('connection.serverBusy')
                : degraded ? t('connection.degraded')
                : syncError ? `${t('connection.syncError')}${syncError}`
                : (attentionCount > 0 && queueLen === 0) ? t('connection.rejectedNotice')
                : t('connection.restored')}
              {queueLen > 0 && ` · ${queueLen} ${t('connection.pending')}`}
            </span>
            {attentionCount > 0 && (
              <button
                onClick={() => setPendingOpen(true)}
                className="shrink-0 px-2 py-0.5 rounded bg-black/10 hover:bg-black/20 transition-colors text-[11px] font-bold"
              >
                <AlertCircle className="w-3 h-3 inline mr-1" />{t('connection.rejectedButton').replace('{count}', String(attentionCount))}
              </button>
            )}
            {degraded && (
              <button
                onClick={() => useOfflineStore.getState().enableManualOffline('connection_degraded')}
                className="shrink-0 px-2 py-0.5 rounded bg-amber-900/10 hover:bg-amber-900/20 transition-colors text-[11px] font-bold"
              >
                <CloudOff className="w-3 h-3 inline mr-1" />{t('connection.workOffline')}
              </button>
            )}
            {manualOffline && (
              <button
                onClick={() => useOfflineStore.getState().disableManualOffline()}
                className="shrink-0 px-2 py-0.5 rounded bg-white/20 hover:bg-white/30 transition-colors text-[11px] font-bold"
              >
                <PlugZap className="w-3 h-3 inline mr-1" />{t('connection.goOnline')}
              </button>
            )}
            {status === 'online' && queueLen > 0 && !syncing && (
              <button
                onClick={handleSync}
                className="shrink-0 px-2 py-0.5 rounded bg-white/20 hover:bg-white/30 transition-colors text-[11px] font-bold"
              >
                <RefreshCw className="w-3 h-3 inline mr-1" />{t('connection.sync')}
              </button>
            )}
            {syncing && <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
    <SurtidoConflictNotice />
    <PendingItemsModal isOpen={pendingOpen} onClose={() => setPendingOpen(false)} />
    </>
  )
}
