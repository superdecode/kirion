import { Tags, User, Clock } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { fmtDateTime } from '../../../core/utils/dateFormat'
import { etiquetadoSummary } from '../utils/etiquetado'

const STATE_CLS = {
  pending: 'bg-warm-100 text-warm-600', assigned: 'bg-accent-100 text-accent-700', completed: 'bg-success-100 text-success-700',
  anomaly: 'bg-danger-100 text-danger-700', no_aplica: 'bg-warm-50 text-warm-500', sin_registro: 'bg-warm-100 text-warm-500',
}

export const stateLabel = (t, state) => (state === 'sin_registro' ? t('va.noRecord') : t(`va.state.${state}`))

/** Etapa "Valor Añadido / Etiquetado" de una orden, entre Surtido y Despacho. */
export default function EtiquetadoInfo({ etiquetado, record, showBoxNote = false }) {
  const { t } = useI18nStore()
  const s = etiquetadoSummary(etiquetado, record)
  const dash = '—'
  const items = [
    { label: t('va.rastreo.requires'), value: s.requiere === null ? t('va.rastreo.unknown') : s.requiere ? t('va.rastreo.yes') : t('va.rastreo.no'), icon: Tags },
    { label: t('va.rastreo.operator'), value: s.operador || dash, icon: User },
    ...(s.members.length > 1 ? [{ label: s.team ? t('va.rastreo.team') : t('va.col.operator'), value: s.team ? `${s.team}: ${s.operador}` : s.operador, icon: User }] : []),
    { label: t('va.rastreo.registeredBy'), value: s.completedBy || s.assignedBy || dash, icon: User },
    { label: t('va.rastreo.assignedAt'), value: s.assignedAt ? fmtDateTime(s.assignedAt) : dash, icon: Clock },
    { label: t('va.rastreo.completedAt'), value: s.completedAt ? fmtDateTime(s.completedAt) : dash, icon: Clock },
  ]
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className={`badge ${STATE_CLS[s.state]}`}>{stateLabel(t, s.state)}</span>
        {s.anomaly && s.state !== 'anomaly' && <span className="badge bg-danger-100 text-danger-700">{t('va.state.anomaly')}: {t(`va.anomaly.reason.${s.anomaly}`)}</span>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {items.map((item) => (
          <div key={item.label} className="rounded-xl border border-white/80 bg-white/85 px-3 py-3">
            <div className="flex items-start gap-2.5">
              <item.icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-500" />
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-warm-400">{item.label}</p>
                <p className="mt-0.5 break-words text-xs font-semibold text-warm-800">{item.value}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
      {showBoxNote && <p className="text-[11px] text-warm-400">{t('va.rastreo.boxNote')}</p>}
    </div>
  )
}
