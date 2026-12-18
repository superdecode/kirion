import { Tags } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { etiquetadoSummary } from '../utils/etiquetado'

/**
 * Estado de Valor Añadido dentro de Despacho: verde si el etiquetado esta completado y una
 * advertencia (sin bloquear) si la orden lo requiere y aun no lo esta. Nada si no aplica.
 */
export default function EtiquetadoChip({ va, meta, compact = false }) {
  const { t } = useI18nStore()
  const s = etiquetadoSummary(va, meta)
  if (s.state === 'no_aplica' || s.requiere !== true) return null
  const done = s.state === 'completed'
  const title = done ? `${t('va.despacho.ok')}${s.operador ? `: ${s.operador}` : ''}` : t('va.despacho.warn')
  const cls = done ? 'bg-success-100 border-success-200 text-success-700' : 'bg-danger-50 border-danger-200 text-danger-700'
  if (compact) {
    return <span title={title} className={`inline-flex h-5 w-5 items-center justify-center rounded-full border ${cls}`}><Tags className="h-3 w-3" /></span>
  }
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-bold ${cls}`}>
      <Tags className="h-2.5 w-2.5" />
      {done ? t('va.despacho.chipOk') : t('va.despacho.chipPending')}
    </span>
  )
}
