import { useSessionEviction } from '../../hooks/useSessionEviction'
import { useI18nStore } from '../../stores/i18nStore'

export default function SessionEvictionModal() {
  const { active, label, finishNow } = useSessionEviction()
  const { t } = useI18nStore()
  if (!active) return null

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 p-4" role="alertdialog" aria-modal="true">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
        <h2 className="text-lg font-semibold text-warm-800">{t('session.evict.title')}</h2>
        <p className="mt-2 text-sm text-warm-600">{t('session.evict.body')}</p>
        <div className="my-5 text-center font-mono text-4xl font-bold text-primary-700" aria-live="polite">{label}</div>
        <p className="text-xs text-warm-500">{t('session.evict.hint')}</p>
        <button type="button" className="btn-primary mt-4 w-full" onClick={finishNow}>{t('session.evict.now')}</button>
      </div>
    </div>
  )
}
