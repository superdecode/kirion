import { useEffect, useState } from 'react'
import { Loader2, AlertCircle, RefreshCw } from 'lucide-react'
import { ensureOutboundReady, isOutboundFullFresh } from '../services/googleSheetsService'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { useI18nStore } from '../../../core/stores/i18nStore'

/**
 * Holds a scanning screen back until the complete outbound sheet is loaded (up to ~1 min),
 * or shows an error with a retry. Once the screen is shown it is never taken away again,
 * and offline work goes straight through to the persisted data.
 */
export default function OutboundReadyGate({ children }) {
  const { t } = useI18nStore()
  const offline = useOfflineStore((s) => s.status === 'offline')
  const [state, setState] = useState(() => (isOutboundFullFresh() ? 'ready' : 'loading'))
  const [attempt, setAttempt] = useState(0)
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (state === 'ready') return undefined
    if (offline) { setState('ready'); return undefined }
    let cancelled = false
    setState('loading')
    setElapsed(0)
    ensureOutboundReady()
      .then(() => { if (!cancelled) setState('ready') })
      .catch(() => { if (!cancelled) setState('error') })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, offline])

  useEffect(() => {
    if (state !== 'loading') return undefined
    const id = setInterval(() => setElapsed((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [state])

  if (state === 'ready') return children

  return (
    <div className="flex h-full min-h-[60vh] items-center justify-center p-6" role="status">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 text-center shadow-lg">
        {state === 'loading' ? (
          <>
            <Loader2 className="mx-auto h-10 w-10 animate-spin text-primary-600" />
            <h2 className="mt-4 text-lg font-semibold text-warm-800">{t('outboundGate.title')}</h2>
            <p className="mt-2 text-sm text-warm-600">{t('outboundGate.body')}</p>
            <p className="mt-3 font-mono text-sm text-warm-500">{t('outboundGate.waiting').replace('{n}', String(elapsed))}</p>
          </>
        ) : (
          <>
            <AlertCircle className="mx-auto h-10 w-10 text-danger-600" />
            <h2 className="mt-4 text-lg font-semibold text-warm-800">{t('outboundGate.errorTitle')}</h2>
            <p className="mt-2 text-sm text-warm-600">{t('outboundGate.errorBody')}</p>
            <button type="button" className="btn-primary mt-5 inline-flex items-center gap-2" onClick={() => setAttempt((n) => n + 1)}>
              <RefreshCw className="h-4 w-4" />{t('outboundGate.retry')}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
