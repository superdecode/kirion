import React, { useMemo, useState } from 'react'
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react'
import { useSurtidoStore } from '../../../modules/Surtido/stores/surtidoStore'
import { listSessionConflicts, retrySessionConflict, discardSessionConflict } from '../../../modules/Surtido/services/surtidoSync'
import { useI18nStore } from '../../stores/i18nStore'
import { useToastStore } from '../../stores/toastStore'

/**
 * Orders whose offline session was blocked because another operator has them open.
 * The scans stay saved on this device; the operator decides to close the other session
 * and retry, or to discard (they go to the rejected list).
 */
export default function SurtidoConflictNotice() {
  const { t } = useI18nStore()
  const pending = useSurtidoStore((s) => s.pendingSync)
  const conflicts = useMemo(() => listSessionConflicts(), [pending])
  const [busy, setBusy] = useState(null)
  if (conflicts.length === 0) return null

  const run = async (key, action) => {
    setBusy(key)
    try {
      await action(key)
    } catch {
      useToastStore.getState().error(t('surtido.conflict.retryFailed'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="bg-red-50 border-b border-red-200 text-red-900" role="alert">
      {conflicts.map((c) => (
        <div key={c.key} className="flex items-center gap-2 px-3 py-1.5 text-xs">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-600" />
          <span className="flex-1 min-w-0">
            {t('surtido.conflict.text')
              .replace('{order}', c.order)
              .replace('{operator}', c.operator || t('surtido.conflict.someone'))
              .replace('{count}', String(c.pendingCount))}
          </span>
          <button
            onClick={() => run(c.key, retrySessionConflict)}
            disabled={busy === c.key}
            className="shrink-0 px-2 py-0.5 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-60 text-[11px] font-bold"
          >
            <RefreshCw className={`w-3 h-3 inline mr-1 ${busy === c.key ? 'animate-spin' : ''}`} />{t('surtido.conflict.retry')}
          </button>
          <button
            onClick={() => run(c.key, discardSessionConflict)}
            disabled={busy === c.key}
            className="shrink-0 px-2 py-0.5 rounded bg-red-900/10 hover:bg-red-900/20 disabled:opacity-60 text-[11px] font-bold"
          >
            <Trash2 className="w-3 h-3 inline mr-1" />{t('surtido.conflict.discard')}
          </button>
        </div>
      ))}
    </div>
  )
}
