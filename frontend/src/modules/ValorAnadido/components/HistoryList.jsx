import { useI18nStore } from '../../../core/stores/i18nStore'
import { fmtDateTime } from '../../../core/utils/dateFormat'

export default function HistoryList({ events }) {
  const { t } = useI18nStore()
  if (events.length === 0) return <p className="text-xs text-warm-400">{t('va.history.empty')}</p>
  return (
    <ol className="space-y-1.5">
      {events.map((e) => (
        <li key={e.id} className="border-l-2 border-warm-200 pl-3 text-xs">
          <div className="flex flex-wrap justify-between gap-1">
            <b className="text-warm-700">{t(`va.action.${e.action}`)}</b><span className="text-warm-400">{fmtDateTime(e.created_at)}</span>
          </div>
          {e.operador_nombres && <div>{t('va.history.operator')}: {e.operador_nombres}{e.team_nombre ? ` (${e.team_nombre})` : ''}</div>}
          <div className="text-warm-500">{t('va.history.actor')}: {e.actor_nombre || '—'}</div>
          {e.reason && <div className="text-warm-600">{e.reason}</div>}
        </li>
      ))}
    </ol>
  )
}
