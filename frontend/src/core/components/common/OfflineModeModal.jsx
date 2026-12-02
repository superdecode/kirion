import { useState, useCallback } from 'react'
import { CloudOff, PlugZap, Download, ListChecks, RefreshCw } from 'lucide-react'
import Modal from './Modal'
import { useOfflineStore } from '../../stores/offlineStore'
import { useToastStore } from '../../stores/toastStore'
import { useI18nStore } from '../../stores/i18nStore'
import { useSurtidoStore } from '../../../modules/Surtido/stores/surtidoStore'
import { useRecepcionEscanearStore } from '../../../modules/Recepcion/stores/recepcionEscanearStore'
import { activateManualOffline } from '../../offline/activateManualOffline'
import { prepararModulo } from '../../offline/prepararTurno'

const REASON_KEYS = {
  NO_OPEN_ORDER: 'offline.toggle.noOpenOrder',
  NO_VALIDATION_MODE: 'offline.toggle.noValidationMode',
  NO_PERSISTENT_STORAGE: 'offline.toggle.noStorage',
  NOT_STORED: 'offline.toggle.storageFull',
}

const WORK_STEPS = ['offline.modal.work1', 'offline.modal.work2', 'offline.modal.work3']
const FINISH_STEPS = ['offline.modal.finish1', 'offline.modal.finish2', 'offline.modal.finish3']

const openRecepcionOrderIds = () =>
  useRecepcionEscanearStore.getState().tabs.map((tab) => tab.orderId).filter(Boolean)

function Block({ icon: Icon, title, keys, t }) {
  return (
    <section className="rounded-2xl border border-warm-100 bg-warm-50/60 p-3">
      <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-warm-500">
        <Icon className="h-3.5 w-3.5" />
        {title}
      </h3>
      <ul className="list-disc space-y-1 pl-4 text-xs leading-snug text-warm-700">
        {keys.map((key) => <li key={key}>{t(key)}</li>)}
      </ul>
    </section>
  )
}

/**
 * Explains the manual offline mode and runs it. Turning it on first downloads the
 * data of the current module; the app only goes offline if that fully succeeds.
 */
export default function OfflineModeModal({ isOpen, onClose, moduleKey }) {
  const { t } = useI18nStore()
  const status = useOfflineStore((s) => s.status)
  const manualOffline = useOfflineStore((s) => s.manualOffline)
  const pending = useOfflineStore((s) => s.queue.length + s.moduleQueue.length)
  const surtidoPending = useSurtidoStore((s) => s.pendingSync.length)
  const [preparing, setPreparing] = useState(false)
  const networkDown = status === 'offline' && !manualOffline
  const pendingTotal = pending + surtidoPending

  const activate = useCallback(async () => {
    setPreparing(true)
    const toast = useToastStore.getState()
    try {
      const { activated, failed } = await activateManualOffline(moduleKey, {
        prepare: (key) => prepararModulo(key, { orderIds: openRecepcionOrderIds() }),
        enable: () => useOfflineStore.getState().enableManualOffline(),
      })
      if (activated) {
        toast.success(t('offline.toggle.ready'))
        onClose()
        return
      }
      const reasonKey = REASON_KEYS[failed[0]?.error]
      const detail = reasonKey ? t(reasonKey) : failed.map((f) => f.step).slice(0, 3).join(', ')
      toast.error(`${t('offline.toggle.failed')} ${detail}`)
    } catch (error) {
      console.error('Offline preparation failed:', error)
      toast.error(t('offline.toggle.failed'))
    } finally {
      setPreparing(false)
    }
  }, [moduleKey, onClose, t])

  const goOnline = useCallback(() => {
    useOfflineStore.getState().disableManualOffline()
    useToastStore.getState().success(t('offline.modal.backOnline'))
    onClose()
  }, [onClose, t])

  const footer = (
    <div className="flex w-full flex-wrap items-center justify-end gap-2">
      <button type="button" onClick={onClose} disabled={preparing} className="btn-ghost text-xs">
        {t('common.close')}
      </button>
      {manualOffline ? (
        <button type="button" onClick={goOnline} className="btn-primary inline-flex items-center gap-2 text-xs">
          <PlugZap className="h-3.5 w-3.5" />
          {t('offline.modal.goOnline')}
        </button>
      ) : (
        <button
          type="button"
          onClick={activate}
          disabled={preparing || networkDown}
          title={networkDown ? t('offline.toggle.noNetwork') : undefined}
          className="btn-primary inline-flex items-center gap-2 text-xs disabled:cursor-not-allowed disabled:opacity-50"
        >
          {preparing
            ? <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
            : <Download className="h-3.5 w-3.5" />}
          {preparing ? t('offline.preparing') : t('offline.modal.activate')}
        </button>
      )}
    </div>
  )

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('offline.modal.title')}
      icon={CloudOff}
      size="lg"
      footer={footer}
      preventBackdropClose={preparing}
    >
      <div className="space-y-3">
        <p className="text-sm text-warm-600">{t('offline.modal.intro')}</p>

        {manualOffline && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            <span className="font-semibold">{t('offline.modal.activeNow')}</span>{' '}
            {t('offline.modal.pendingCount').replace('{count}', String(pendingTotal))}
          </div>
        )}

        {moduleKey && (
          <p className="text-xs text-warm-600">
            <span className="font-semibold text-warm-700">{t('offline.modal.whatTitle')}:</span>{' '}
            {t(`offline.modal.module.${moduleKey}`)}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Block icon={ListChecks} title={t('offline.modal.workTitle')} keys={WORK_STEPS} t={t} />
          <Block icon={RefreshCw} title={t('offline.modal.finishTitle')} keys={FINISH_STEPS} t={t} />
        </div>

        <p className="text-[11px] leading-snug text-warm-400">{t('offline.modal.note')}</p>
      </div>
    </Modal>
  )
}
