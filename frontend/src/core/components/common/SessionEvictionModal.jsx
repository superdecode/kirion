import { useEffect, useState } from 'react'
import { useSessionEviction } from '../../hooks/useSessionEviction'
import { useI18nStore } from '../../stores/i18nStore'

function SharedAccountNotice({ lockSeconds, shownAt, onChangePassword, onDismiss, t }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [])
  const remaining = Math.max(0, Math.ceil(lockSeconds - (now - shownAt) / 1000))

  return (
    <div className="fixed inset-0 z-[900] flex items-center justify-center bg-black/60 p-4" role="alertdialog" aria-modal="true">
      <div className="w-full max-w-md rounded-2xl border border-warning-200 bg-white p-6 shadow-xl">
        <h2 className="text-lg font-semibold text-warm-800">{t('session.shared.title')}</h2>
        <p className="mt-2 text-sm text-warm-600">{t('session.shared.body')}</p>
        <p className="mt-3 text-sm font-medium text-warm-700">{t('session.shared.action')}</p>
        <div className="mt-5 flex flex-col gap-2">
          <button type="button" className="btn-primary w-full" onClick={onChangePassword}>{t('session.shared.changePassword')}</button>
          <button type="button" className="btn-secondary w-full" disabled={remaining > 0} onClick={onDismiss}>
            {remaining > 0 ? t('session.shared.wait').replace('{n}', String(remaining)) : t('session.shared.dismiss')}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function SessionEvictionModal() {
  const { active, held, busy, pending, offline, label, retry, exportPending, signOutNow, noticeVisible, notice, dismissNotice } = useSessionEviction()
  const { t } = useI18nStore()
  if (!active) {
    if (!noticeVisible) return null
    const changePassword = () => {
      dismissNotice()
      window.dispatchEvent(new CustomEvent('wms:open-change-password'))
    }
    return <SharedAccountNotice lockSeconds={notice.lockSeconds} shownAt={notice.shownAt} onChangePassword={changePassword} onDismiss={dismissNotice} t={t} />
  }

  const confirmSignOut = () => {
    if (pending === 0 || window.confirm(t('session.evict.confirmLeave'))) signOutNow()
  }

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 p-4" role="alertdialog" aria-modal="true">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
        <h2 className="text-lg font-semibold text-warm-800">
          {held ? t('session.evict.heldTitle') : t('session.evict.title')}
        </h2>
        <p className="mt-2 text-sm text-warm-600">
          {held ? t('session.evict.heldBody') : t('session.evict.body')}
        </p>

        {!held && (
          <div className="my-5 text-center font-mono text-4xl font-bold text-primary-700" aria-live="polite">{label}</div>
        )}

        {(offline || pending > 0) && (
          <div className="my-4 rounded-xl border border-warning-200 bg-warning-50 p-3 text-sm text-warm-700" role="status">
            {offline && <p className="font-medium">{t('session.evict.offline')}</p>}
            {pending > 0 && <p>{t('session.evict.pending').replace('{n}', String(pending))}</p>}
          </div>
        )}

        {!held && <p className="text-xs text-warm-500">{t('session.evict.hint')}</p>}

        <div className="mt-4 flex flex-col gap-2">
          {pending > 0 && (
            <button type="button" className="btn-secondary w-full" onClick={exportPending}>
              {t('session.evict.export')}
            </button>
          )}
          {held && (
            <button type="button" className="btn-primary w-full" disabled={busy} onClick={retry}>
              {busy ? t('session.evict.sending') : t('session.evict.retry')}
            </button>
          )}
          <button type="button" className={held ? 'btn-secondary w-full' : 'btn-primary w-full'} onClick={confirmSignOut}>
            {t('session.evict.now')}
          </button>
        </div>
      </div>
    </div>
  )
}
