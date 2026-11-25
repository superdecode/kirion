import { useState, useEffect, useCallback } from 'react'
import { DownloadCloud } from 'lucide-react'
import { useToastStore } from '../../stores/toastStore'
import { useI18nStore } from '../../stores/i18nStore'
import { prepararTurno, getTurnoStatus } from '../../offline/prepararTurno'

const HOUR_MS = 3600 * 1000

function formatAge(fetchedAt) {
  const elapsed = Math.max(0, Date.now() - fetchedAt)
  return elapsed < HOUR_MS
    ? `${Math.max(1, Math.round(elapsed / 60000))} min`
    : `${Math.floor(elapsed / HOUR_MS)} h`
}

/**
 * Downloads the shift snapshot for offline work.
 * variant "banner": inline button inside the connection banner row.
 * variant "strip": own thin strip, rendered only while the snapshot is missing or stale.
 */
export default function PrepareOfflineButton({ variant = 'banner', tone = 'dark' }) {
  const { t } = useI18nStore()
  const [status, setStatus] = useState(null)
  const [running, setRunning] = useState(false)

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await getTurnoStatus())
    } catch {
      setStatus({ fetchedAt: null, stale: true })
    }
  }, [])

  useEffect(() => { refreshStatus() }, [refreshStatus])

  const handleClick = useCallback(async () => {
    if (running) return
    setRunning(true)
    const toast = useToastStore.getState()
    try {
      const { ok, failed } = await prepararTurno()
      if (failed.length === 0) toast.success(t('offline.ready').replace('{age}', formatAge(Date.now())))
      else if (ok.length > 0) toast.warning(`${t('offline.failed')} (${failed.length})`)
      else toast.error(t('offline.failed'))
    } catch {
      toast.error(t('offline.failed'))
    } finally {
      setRunning(false)
      refreshStatus()
    }
  }, [running, t, refreshStatus])

  if (!status) return null
  if (variant === 'strip' && !status.stale && !running) return null

  const label = running
    ? t('offline.preparing')
    : status.fetchedAt === null
      ? t('offline.prepare')
      : status.stale
        ? t('offline.stale')
        : t('offline.ready').replace('{age}', formatAge(status.fetchedAt))

  const toneClass = tone === 'light'
    ? 'bg-amber-900/10 hover:bg-amber-900/20'
    : variant === 'strip'
      ? 'bg-warm-100 hover:bg-warm-200 text-warm-700'
      : 'bg-white/20 hover:bg-white/30'

  const button = (
    <button
      onClick={handleClick}
      disabled={running}
      className={`shrink-0 px-2 py-0.5 rounded transition-colors text-[11px] font-bold disabled:opacity-70 ${toneClass}`}
    >
      {running
        ? <span className="inline-block w-3 h-3 mr-1 align-[-2px] border-2 border-current border-t-transparent rounded-full animate-spin" />
        : <DownloadCloud className="w-3 h-3 inline mr-1" />}
      {label}
    </button>
  )

  if (variant === 'strip') {
    return (
      <div className="flex items-center justify-end px-3 py-1 bg-warm-50 border-b border-warm-100">
        {button}
      </div>
    )
  }
  return button
}
