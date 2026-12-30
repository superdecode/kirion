import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, XCircle, ScanLine, LogOut } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import ScanInputBar from '../../Shared/Wms/ScanInputBar'
import { playSound, initAudio } from '../../Shared/Wms/playSound'
import { fmtTimeShort } from '../../../core/utils/dateFormat'
import { completeOrders } from '../services/valorAnadidoService'
import { parseOrderList } from '../utils/orderList'
import { processCompletion, submitCompletion, withDecision, countOutcomes } from '../utils/completeFlow'
import AssigneePicker, { emptyAssignee, assigneeIsEmpty, toApiAssignee } from './AssigneePicker'
import { resultText } from './ResultMessage'
import CompletionDecision from './CompletionDecision'

/**
 * Modo "Completar ordenes": el cursor siempre queda en la captura, cada lectura valida se
 * cierra sin confirmar y responde con color y sonido. Un error no detiene las demas.
 * Las lecturas se procesan en fila, asi una doble lectura rapida ve la orden ya completada.
 */
export default function CompleteMode({ operators, teams, index, vaMap, canAssign, online, onExit }) {
  const { t } = useI18nStore()
  const qc = useQueryClient()
  const inputRef = useRef(null)
  const chain = useRef(Promise.resolve())
  const [log, setLog] = useState([])
  const [flash, setFlash] = useState(null)
  const [pasteText, setPasteText] = useState('')
  const [pasteOpen, setPasteOpen] = useState(false)
  const [assignWith, setAssignWith] = useState(emptyAssignee)
  const [needAssign, setNeedAssign] = useState([])
  const [needDecision, setNeedDecision] = useState([])

  const focusInput = useCallback(() => requestAnimationFrame(() => inputRef.current?.focus()), [])
  useEffect(() => { initAudio(); focusInput() }, [focusInput])
  // El cursor no se pierde: si el foco sale a ningun control, vuelve a la captura.
  useEffect(() => {
    const onOut = (e) => { if (!e.relatedTarget) setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) focusInput() }, 0) }
    document.addEventListener('focusout', onOut)
    return () => document.removeEventListener('focusout', onOut)
  }, [focusInput])

  const record = useCallback((entries) => {
    setLog((prev) => [...entries.map((e) => ({ ...e, time: new Date() })).reverse(), ...prev].slice(0, 300))
    const allOk = entries.every((e) => e.ok)
    playSound(allOk ? 'success' : 'error')
    setFlash(allOk ? 'ok' : 'bad')
    setTimeout(() => setFlash(null), 700)
  }, [])

  // `job` trae codigos leidos ({ codes }) u ordenes ya resueltas con su decision ({ orders }).
  const run = useCallback(async (job, assignment) => {
    const common = { assignment, complete: completeOrders, describe: (r) => resultText(t, r), t }
    const { entries, needAssign: lacking, needDecision: asking } = job.orders
      ? await submitCompletion({ orders: job.orders, ...common })
      : await processCompletion({ codes: job.codes, index, vaMap, ...common })
    setNeedDecision((prev) => [...prev.filter((d) => !asking.some((a) => a.order.obc === d.order.obc)), ...asking])
    setNeedAssign((prev) => [...prev.filter((o) => !lacking.some((l) => l.obc === o.obc)), ...lacking])
    qc.invalidateQueries({ queryKey: ['va-overview'] })
    record(entries)
  }, [index, vaMap, qc, record, t])

  const enqueue = useCallback((job, assignment = null) => {
    chain.current = chain.current.then(() => run(job, assignment)).catch(() => {})
    return chain.current
  }, [run])

  const assignAndComplete = async () => {
    if (assigneeIsEmpty(assignWith)) return
    const pending = needAssign
    setNeedAssign([])
    await enqueue({ orders: pending }, toApiAssignee(assignWith))
    focusInput()
  }

  const skipDecision = (item) => { setNeedDecision((prev) => prev.filter((d) => d !== item)); focusInput() }
  const decide = (item, decision) => {
    skipDecision(item)
    enqueue({ orders: [withDecision(item.order, decision)] }, item.assignment)
  }

  const { ok: okCount, bad: badCount } = useMemo(() => countOutcomes(log), [log])

  return (
    <section
      className={`card space-y-2 p-3 transition-colors ${
        flash === 'ok' ? '!border-success-300 !bg-success-50' : flash === 'bad' ? '!border-danger-300 !bg-danger-50' : ''
      }`}
      aria-live="polite" aria-label={t('va.complete.title')}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-1.5 text-sm font-bold text-warm-800"><ScanLine size={15} className="text-success-600" /> {t('va.complete.modo')}</h2>
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-success-700"><CheckCircle2 size={13} /> {t('va.complete.ok')}: {okCount}</span>
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-danger-700"><XCircle size={13} /> {t('va.complete.errors')}: {badCount}</span>
        <button type="button" aria-expanded={pasteOpen} className="ml-auto text-xs font-semibold text-primary-600 hover:text-primary-700" onClick={() => setPasteOpen((v) => !v)}>
          {t('va.complete.pasteToggle')}
        </button>
        <button type="button" className="inline-flex items-center gap-1 text-xs text-warm-500 hover:text-warm-700" onClick={onExit}><LogOut size={12} /> {t('va.complete.exit')}</button>
      </div>
      {!online && <p className="rounded-lg bg-warning-100 px-3 py-1.5 text-xs font-semibold text-warning-800">{t('va.complete.offline')}</p>}

      <ScanInputBar inputRef={inputRef} onSubmit={(code) => enqueue({ codes: [code] })} disabled={!online} placeholder={t('va.complete.placeholder')} buttonLabel={t('va.complete.submit')} />

      {pasteOpen && (
        <div className="flex gap-2">
          <textarea rows={2} className="input-field flex-1 font-mono text-xs" value={pasteText} onChange={(e) => setPasteText(e.target.value)}
            placeholder={t('va.complete.pasteLabel')} aria-label={t('va.complete.pasteLabel')} />
          <button type="button" className="btn-secondary self-start text-xs" disabled={!pasteText.trim() || !online}
            onClick={() => { enqueue({ codes: parseOrderList(pasteText) }); setPasteText(''); focusInput() }}>
            {t('va.complete.pasteButton')}
          </button>
        </div>
      )}

      {needDecision.length > 0 && (
        <CompletionDecision key={`${needDecision[0].order.obc}-${needDecision[0].question.cancelled}`} item={needDecision[0]} pending={needDecision.length} busy={!online} onDecide={decide} onSkip={skipDecision} />
      )}

      {needAssign.length > 0 && canAssign && (
        <div className="space-y-2 rounded-lg bg-warning-50 p-2.5">
          <p className="text-xs font-semibold text-warning-800">{t('va.complete.assignHint')} <span className="font-mono">{needAssign.map((o) => o.obc).join(', ')}</span></p>
          <AssigneePicker operators={operators} teams={teams} value={assignWith} onChange={setAssignWith} />
          <button type="button" className="btn-primary" disabled={assigneeIsEmpty(assignWith)} onClick={assignAndComplete}>{t('va.complete.assignHere')}</button>
        </div>
      )}

      {log.length > 0 && (
        <div className="max-h-40 overflow-auto rounded-lg border border-warm-100 bg-white">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-warm-50 text-left text-warm-500">
              <tr><th className="px-2 py-1">{t('va.col.order')}</th><th className="px-2 py-1">{t('va.col.operator')}</th><th className="px-2 py-1">{t('va.complete.col.time')}</th><th className="px-2 py-1">{t('va.complete.col.result')}</th></tr>
            </thead>
            <tbody>
              {log.map((e, i) => (
                <tr key={`${e.obc}-${i}`} className={!e.ok ? 'text-danger-700' : e.warning ? 'bg-warning-50 text-warning-800' : 'text-success-700'}>
                  <td className="px-2 py-1 font-mono font-semibold">{e.obc}</td>
                  <td className="px-2 py-1">{e.operador || '—'}</td>
                  <td className="px-2 py-1">{fmtTimeShort(e.time)}</td>
                  <td className="px-2 py-1">{e.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
