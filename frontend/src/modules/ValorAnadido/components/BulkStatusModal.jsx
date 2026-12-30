import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { completeOrders, unassignOrders, reopenOrder, markAnomaly, resolveAnomaly } from '../services/valorAnadidoService'
import { orderPayload } from '../utils/etiquetado'
import { runEach } from '../utils/bulk'
import { ANOMALY_REASONS } from './AnomalySection'
import BulkResults from './BulkResults'
import CompletionDecision from './CompletionDecision'
import { withDecision } from '../utils/completeFlow'
import { apiErrorText } from '../utils/apiError'

/** Cambio de estado de las ordenes seleccionadas. Solo ofrece lo que permite el rol. */
export default function BulkStatusModal({ rows, can, onClose, onDone }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const options = [
    can.complete && 'complete', can.complete && 'anomaly', can.resolve && 'resolve',
    can.reassign && 'unassign', can.reopen && 'reopen',
  ].filter(Boolean)
  const [action, setAction] = useState(options[0])
  const [motivo, setMotivo] = useState(ANOMALY_REASONS[0])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState(null)
  const [questions, setQuestions] = useState([])
  const needsText = action === 'anomaly' || action === 'reopen'

  const execute = async () => {
    const note = text.trim()
    if (action === 'complete') return (await completeOrders(rows.map((r) => orderPayload(r.record, r.va)))).data.results
    if (action === 'unassign') return (await unassignOrders(rows.map((r) => r.obc))).data.results
    if (action === 'reopen') return runEach(rows, (r) => reopenOrder(r.obc, note))
    if (action === 'resolve') return runEach(rows, (r) => resolveAnomaly(r.obc))
    return runEach(rows, (r) => markAnomaly(r.obc, { motivo, nota: note, cajas: r.cajas }))
  }

  // Completar en bloque: lo que necesita respuesta se pregunta orden por orden.
  const settle = (list, pending) => {
    setQuestions(pending)
    if (pending.length === 0 && list.every((r) => r.ok)) onDone()
    else setResults(list)
  }
  const decide = async (item, decision) => {
    setBusy(true)
    try {
      const order = withDecision(item.order, decision)
      const [res] = (await completeOrders([order])).data.results
      qc.invalidateQueries({ queryKey: ['va-overview'] })
      const rest = questions.filter((q) => q !== item)
      settle(results.map((r) => (r.obc === order.obc ? res : r)), res.code === 'needs_decision' ? [{ order, question: res }, ...rest] : rest)
    } catch (err) {
      toast.error(apiErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }
  const skip = (item) => setQuestions((prev) => prev.filter((q) => q !== item))

  const apply = async () => {
    setBusy(true)
    try {
      const list = await execute()
      const ok = list.filter((r) => r.ok).length
      toast.success(t('va.assign.done').replace('{ok}', ok).replace('{bad}', list.length - ok))
      qc.invalidateQueries({ queryKey: ['va-overview'] })
      settle(list, list.filter((r) => r.code === 'needs_decision').map((question) => {
        const row = rows.find((r) => r.obc === question.obc)
        return { order: orderPayload(row.record, row.va), question }
      }))
    } catch (err) {
      toast.error(apiErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  if (questions.length > 0) {
    return <CompletionDecision key={`${questions[0].order.obc}-${questions[0].question.cancelled}`} item={questions[0]} pending={questions.length} busy={busy} onDecide={decide} onSkip={skip} />
  }

  const footer = (
    <div className="flex w-full justify-end gap-2">
      <button type="button" className="btn-secondary text-xs" onClick={results ? onDone : onClose}>{t(results ? 'common.close' : 'common.cancel')}</button>
      {!results && <button type="button" className="btn-primary text-xs" disabled={busy || !action || (needsText && !text.trim())} onClick={apply}>{t('va.bulk.apply')}</button>}
    </div>
  )
  return (
    <Modal isOpen onClose={results ? onDone : onClose} title={t('va.bulk.statusTitle').replace('{n}', rows.length)} icon={RefreshCw} size="md" footer={footer}>
      {results ? <BulkResults results={results} /> : (
        <div className="space-y-2">
          {options.map((key) => (
            <label key={key} className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold ${action === key ? 'border-primary-400 bg-primary-50 text-primary-700' : 'border-warm-100 text-warm-600'}`}>
              <input type="radio" name="va-bulk-status" checked={action === key} onChange={() => setAction(key)} /> {t(`va.bulk.${key}`)}
            </label>
          ))}
          {action === 'anomaly' && (
            <select className="select-field w-full text-sm" value={motivo} onChange={(e) => setMotivo(e.target.value)} aria-label={t('va.anomaly.reasonLabel')}>
              {ANOMALY_REASONS.map((key) => <option key={key} value={key}>{t(`va.anomaly.reason.${key}`)}</option>)}
            </select>
          )}
          {needsText && (
            <textarea rows={2} maxLength={500} className="input-field w-full text-sm" value={text} onChange={(e) => setText(e.target.value)}
              placeholder={t(action === 'reopen' ? 'va.bulk.reason' : 'va.anomaly.notePlaceholder')} aria-label={t(action === 'reopen' ? 'va.bulk.reason' : 'va.anomaly.notePlaceholder')} />
          )}
        </div>
      )}
    </Modal>
  )
}
