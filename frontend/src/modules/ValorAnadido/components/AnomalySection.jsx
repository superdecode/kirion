import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { fmtDateTime } from '../../../core/utils/dateFormat'
import { markAnomaly, resolveAnomaly } from '../services/valorAnadidoService'
import { apiErrorText } from '../utils/apiError'

export const ANOMALY_REASONS = ['material_no_encontrado', 'orden_no_encontrada', 'otro']

/** Se puede marcar una anormalidad mientras la orden requiere etiquetado, no esta completada y no tiene ya una. */
export const canMarkAnomaly = (row, canEdit) => Boolean(canEdit && row.requiere && row.vaState !== 'completed' && !row.anomaly)

/**
 * Anormalidad de una orden: muestra la registrada (con boton para resolverla) o el formulario para marcarla.
 * El boton que abre el formulario vive en el pie del modal; aqui solo se controla `open`.
 */
export default function AnomalySection({ row, canResolve, open, onClose }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [motivo, setMotivo] = useState(ANOMALY_REASONS[0])
  const [nota, setNota] = useState('')

  const done = (res) => {
    if (!res.data.ok) toast.error(t(`va.code.${res.data.code}`))
    onClose()
    setNota('')
    qc.invalidateQueries({ queryKey: ['va-overview'] })
    qc.invalidateQueries({ queryKey: ['va-events', row.obc] })
  }
  const fail = (err) => toast.error(apiErrorText(err, t))
  const mark = useMutation({ mutationFn: () => markAnomaly(row.obc, { motivo, nota: nota.trim(), cajas: row.cajas }), onSuccess: done, onError: fail })
  const resolve = useMutation({ mutationFn: () => resolveAnomaly(row.obc), onSuccess: done, onError: fail })

  if (row.anomaly) {
    return (
      <div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-danger-200 bg-danger-50 p-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-bold text-danger-700"><AlertTriangle size={14} /> {t(`va.anomaly.reason.${row.anomaly.motivo}`)}</p>
          <p className="whitespace-pre-wrap break-words text-sm text-warm-800">{row.anomaly.nota}</p>
          <p className="text-[10px] text-warm-500">{row.anomaly.por || '—'} · {fmtDateTime(row.anomaly.at)}</p>
        </div>
        {canResolve && <button type="button" className="btn-secondary text-xs" disabled={resolve.isPending} onClick={() => resolve.mutate()}>{t('va.anomaly.resolve')}</button>}
      </div>
    )
  }
  if (!open) return null
  return (
    <div className="space-y-2 rounded-xl border border-danger-200 bg-danger-50/60 p-3">
      <select className="select-field w-full max-w-xs text-sm" value={motivo} onChange={(e) => setMotivo(e.target.value)} aria-label={t('va.anomaly.reasonLabel')}>
        {ANOMALY_REASONS.map((key) => <option key={key} value={key}>{t(`va.anomaly.reason.${key}`)}</option>)}
      </select>
      <textarea rows={2} maxLength={500} autoFocus className="input-field w-full text-sm" placeholder={t('va.anomaly.notePlaceholder')} aria-label={t('va.anomaly.notePlaceholder')}
        value={nota} onChange={(e) => setNota(e.target.value)} />
      <div className="flex gap-2">
        <button type="button" className="btn-primary text-xs" disabled={!nota.trim() || mark.isPending} onClick={() => mark.mutate()}>{t('va.anomaly.save')}</button>
        <button type="button" className="btn-secondary text-xs" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </div>
  )
}
