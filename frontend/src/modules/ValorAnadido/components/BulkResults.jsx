import { useI18nStore } from '../../../core/stores/i18nStore'
import ResultMessage from './ResultMessage'

/** Ordenes a las que no se pudo aplicar la accion, con su motivo. */
export default function BulkResults({ results }) {
  const { t } = useI18nStore()
  const failed = results.filter((r) => !r.ok)
  if (failed.length === 0) return null
  return (
    <div className="rounded-xl border border-danger-200 bg-danger-50 p-3">
      <p className="mb-1 text-xs font-bold text-danger-700">{t('va.bulk.failed')}</p>
      <ul className="max-h-32 space-y-0.5 overflow-auto text-xs text-danger-700">
        {failed.map((r) => <li key={r.obc}><span className="font-mono font-semibold">{r.obc}</span>: <ResultMessage t={t} result={r} /></li>)}
      </ul>
    </div>
  )
}
