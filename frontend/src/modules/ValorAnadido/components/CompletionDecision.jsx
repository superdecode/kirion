import { useState } from 'react'
import { HelpCircle, PackageSearch, Ban, AlertTriangle } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { initialAnswer, readAnswer } from '../utils/completionDecision'

function Option({ name, checked, onSelect, title, hint }) {
  return (
    <label className={`flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 transition-colors ${checked ? 'border-primary-400 bg-primary-50' : 'border-warm-100 hover:bg-warm-50'}`}>
      <input type="radio" name={name} className="mt-0.5" checked={checked} onChange={onSelect} />
      <span className="min-w-0">
        <span className={`block text-sm font-semibold ${checked ? 'text-primary-700' : 'text-warm-700'}`}>{title}</span>
        <span className="mt-0.5 block text-xs text-warm-500">{hint}</span>
      </span>
    </label>
  )
}

function CountField({ id, label, value, max, invalid, onChange }) {
  const { t } = useI18nStore()
  return (
    <div>
      <label htmlFor={id} className="text-xs font-semibold text-warm-700">{label}</label>
      <div className="mt-1 flex items-center gap-2">
        <input id={id} type="number" inputMode="numeric" min="0" max={max ?? undefined} aria-invalid={invalid} value={value} onChange={(e) => onChange(e.target.value)}
          className={`input-field !w-24 !px-3 !py-2 tabular-nums ${invalid ? '!border-danger-300' : ''}`} />
        {max !== null && max !== undefined && <span className="text-xs text-warm-500">{t('va.decision.of').replace('{n}', max)}</span>}
      </div>
    </div>
  )
}

/** Contenido de la pregunta (sin ventana): cancelada en Surtido, o cajas que aun no aparecen. */
export function DecisionForm({ question, answer, onChange }) {
  const { t } = useI18nStore()
  const missing = question.cajas_faltantes ?? []
  const set = (patch) => onChange({ ...answer, ...patch })

  if (question.cancelled) {
    return (
      <div className="space-y-3">
        <p className="flex items-start gap-2 text-sm text-warm-700"><Ban size={16} className="mt-0.5 shrink-0 text-danger-500" /> {t('va.decision.cancelled')}</p>
        <div className="space-y-2" role="radiogroup" aria-label={t('va.decision.cancelled')}>
          <Option name="va-processed" checked={answer.procesada === true} onSelect={() => set({ procesada: true })} title={t('va.decision.processed')} hint={t('va.decision.processedHint')} />
          <Option name="va-processed" checked={answer.procesada === false} onSelect={() => set({ procesada: false })} title={t('va.decision.notProcessed')} hint={t('va.decision.notProcessedHint')} />
        </div>
      </div>
    )
  }

  const { boxes, sku, hasSku, boxesOk, skuOk } = readAnswer(question, answer)
  const partial = answer.tipo === 'parcial'
  const intro = t(missing.length > 0 ? 'va.decision.boxes' : 'va.decision.material')
  return (
    <div className="space-y-3">
      <p className="flex items-start gap-2 text-sm text-warm-700">
        {missing.length > 0 ? <PackageSearch size={16} className="mt-0.5 shrink-0 text-warning-600" /> : <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warning-600" />} {intro}
      </p>
      {missing.length > 0 && (
        <div className="rounded-xl border border-warm-100 bg-warm-50 p-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-warm-500">{t('va.decision.list')} ({missing.length})</p>
          <ul className="mt-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
            {missing.map((code) => <li key={code} className="rounded-md border border-warm-200 bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold text-warm-700">{code}</li>)}
          </ul>
        </div>
      )}
      <div className="space-y-2" role="radiogroup" aria-label={intro}>
        <Option name="va-completion" checked={partial} onSelect={() => set({ tipo: 'parcial' })} title={t('va.decision.partial')} hint={t('va.decision.partialHint')} />
        {partial && (
          <div className="flex flex-wrap gap-x-6 gap-y-3 rounded-xl bg-warm-50 px-3 py-3">
            <CountField id="va-less-boxes" label={t('va.decision.lessBoxes')} value={boxes} max={question.cajas} invalid={!boxesOk} onChange={(v) => set({ boxes: v })} />
            {hasSku && <CountField id="va-less-sku" label={t('va.decision.lessSku')} value={sku} max={question.sku_etiquetas} invalid={!skuOk} onChange={(v) => set({ sku: v })} />}
          </div>
        )}
        <Option name="va-completion" checked={answer.tipo === 'total'} onSelect={() => set({ tipo: 'total' })} title={t('va.decision.total')} hint={t('va.decision.totalHint')} />
      </div>
    </div>
  )
}

/** Ventana que pregunta antes de completar. Usar con `key` por pregunta para que cada una empiece limpia. */
export default function CompletionDecision({ item, pending = 1, busy = false, onDecide, onSkip }) {
  const { t } = useI18nStore()
  const [answer, setAnswer] = useState(() => initialAnswer(item.question))
  const { decision } = readAnswer(item.question, answer)
  const footer = (
    <div className="flex w-full flex-wrap items-center gap-2">
      {pending > 1 && <span className="text-xs text-warm-500">{t('va.decision.pending').replace('{n}', pending - 1)}</span>}
      <div className="ml-auto flex gap-2">
        <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={() => onSkip(item)}>{t('va.decision.later')}</button>
        <button type="button" className="btn-primary text-xs" disabled={busy || !decision} onClick={() => onDecide(item, decision)}>{t('va.decision.confirm')}</button>
      </div>
    </div>
  )
  return (
    <Modal isOpen onClose={() => onSkip(item)} title={<>{t('va.decision.title')} <span className="font-mono text-primary-700">{item.order.obc}</span></>} icon={HelpCircle} size="md" footer={footer} preventBackdropClose>
      <DecisionForm question={item.question} answer={answer} onChange={setAnswer} />
    </Modal>
  )
}
