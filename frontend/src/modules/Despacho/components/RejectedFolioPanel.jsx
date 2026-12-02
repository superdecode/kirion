import { AlertTriangle } from 'lucide-react'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { rejectedFolioInfo } from '../utils/offlineFolio'

/**
 * Replaces the scan screen of a folio whose queued create was rejected by the
 * server: no more scans may be queued for it. Names the blocking folio when known.
 */
export default function RejectedFolioPanel({ folioId, onClose }) {
  const t = useI18nStore((s) => s.t)
  const rejectedFolios = useOfflineStore((s) => s.rejectedFolios)
  const rejectedFolioNumeros = useOfflineStore((s) => s.rejectedFolioNumeros)
  const info = rejectedFolioInfo({ rejectedFolios, rejectedFolioNumeros }, folioId)
  if (!info) return null
  const message = info.existingFolioNumero
    ? t('desp.validar.folioRejectedExisting').replace('{folio}', String(info.existingFolioNumero))
    : t('desp.validar.folioRejectedGeneric').replace('{reason}', String(info.reason))

  return (
    <div className="flex-1 flex items-center justify-center p-6" role="alert">
      <div className="max-w-md rounded-2xl border border-danger-200 bg-danger-50 p-5 text-center">
        <AlertTriangle className="mx-auto mb-2 h-8 w-8 text-danger-600" />
        <p className="mb-1 text-sm font-bold text-danger-800">{t('desp.validar.folioRejectedTitle')}</p>
        <p className="mb-4 text-sm text-danger-700">{message}</p>
        <button type="button" onClick={onClose} className="btn-primary px-4 py-2 text-sm">
          {t('desp.validar.folioRejectedClose')}
        </button>
      </div>
    </div>
  )
}
