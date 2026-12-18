import { useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ClipboardPaste, Trash2, UserCheck, UserMinus, X } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import ScanInputBar from '../../Shared/Wms/ScanInputBar'
import { playSound } from '../../Shared/Wms/playSound'
import { assignOrders, unassignOrders } from '../services/valorAnadidoService'
import { parseOrderList } from '../utils/orderList'
import { resolveCodes, orderPayload } from '../utils/etiquetado'
import AssigneePicker, { emptyAssignee, assigneeIsEmpty, toApiAssignee } from './AssigneePicker'
import ResultMessage from './ResultMessage'

/**
 * Asignacion rapida: elegir operador o equipo y juntar ordenes escaneando, pegando una lista
 * o seleccionando filas de la tabla. Las que no existen en la hoja se reportan, no se mandan.
 */
export default function AssignPanel({ operators, teams, index, vaMap, workload, canUnassign }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const scanRef = useRef(null)
  const [assignee, setAssignee] = useState(emptyAssignee)
  const [queue, setQueue] = useState([])
  const [pasteText, setPasteText] = useState('')
  const [results, setResults] = useState([])

  const resolved = useMemo(() => resolveCodes(queue, index), [queue, index])
  const total = queue.length

  const addCodes = (codes) => setQueue((prev) => parseOrderList([...prev, ...codes]))
  const finish = (data) => {
    const list = data.results ?? []
    const ok = list.filter((r) => r.ok).length
    setResults(list)
    playSound(ok === list.length ? 'success' : 'warning')
    toast.success(t('va.assign.done').replace('{ok}', ok).replace('{bad}', list.length - ok))
    qc.invalidateQueries({ queryKey: ['va-overview'] })
    setQueue([])
  }

  const assignMut = useMutation({
    mutationFn: ({ orders }) => assignOrders(orders, toApiAssignee(assignee)),
    onSuccess: (res, { missing }) => finish({ results: [...missing, ...res.data.results] }),
    onError: () => { playSound('error'); toast.error(t('toast.error')) },
  })
  const unassignMut = useMutation({
    mutationFn: ({ orders }) => unassignOrders(orders),
    onSuccess: (res) => finish(res.data),
    onError: () => { playSound('error'); toast.error(t('toast.error')) },
  })

  const collect = () => {
    const all = resolveCodes(queue, index)
    const found = all.filter((r) => r.record).map((r) => orderPayload(r.record, vaMap[r.record.outboundOrderNo]))
    const missing = all.filter((r) => !r.record).map((r) => ({ obc: r.input, ok: false, code: 'not_found_sheet' }))
    return { found, missing }
  }

  const submit = () => {
    if (assigneeIsEmpty(assignee)) { toast.error(t('va.assign.needOperator')); return }
    const { found, missing } = collect()
    if (found.length + missing.length === 0) { toast.error(t('va.assign.needOrders')); return }
    if (found.length === 0) { finish({ results: missing }); return }
    assignMut.mutate({ orders: found, missing })
  }
  const unassign = () => {
    const { found } = collect()
    if (found.length === 0) { toast.error(t('va.assign.needOrders')); return }
    unassignMut.mutate({ orders: found.map((o) => o.obc) })
  }

  const busy = assignMut.isPending || unassignMut.isPending
  return (
    <section className="space-y-4" aria-label={t('va.assign.title')}>
      <AssigneePicker operators={operators} teams={teams} value={assignee} onChange={setAssignee} />

      <div className="space-y-3">
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-warm-500">{t('va.assign.scan')}</p>
          <ScanInputBar
            inputRef={scanRef} onSubmit={(code) => addCodes([code])} disabled={busy}
            placeholder={t('va.assign.scanPlaceholder')} buttonLabel={t('va.assign.addList')}
          />
        </div>
        <div className="space-y-1.5">
          <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-warm-500">
            <ClipboardPaste size={12} /> {t('va.assign.paste')}
          </p>
          <div className="flex gap-2">
            <textarea
              rows={2} value={pasteText} onChange={(e) => setPasteText(e.target.value)} className="input-field min-h-[44px] flex-1 font-mono text-xs"
              placeholder={t('va.assign.pastePlaceholder')} aria-label={t('va.assign.paste')}
            />
            <button type="button" className="btn-secondary self-start" disabled={!pasteText.trim()}
              onClick={() => { addCodes(parseOrderList(pasteText)); setPasteText('') }}>
              {t('va.assign.addList')}
            </button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-warm-600">
        <span>{t('va.assign.queued').replace('{n}', queue.length)}</span>
        {queue.length > 0 && (
          <button type="button" className="inline-flex items-center gap-1 text-danger-600 hover:underline" onClick={() => setQueue([])}>
            <Trash2 size={12} /> {t('va.assign.clearList')}
          </button>
        )}
      </div>

      {resolved.length > 0 && (
        <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">
          {resolved.map(({ input, record }) => (
            <span key={input} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] ${record ? 'bg-warm-100 text-warm-700' : 'bg-danger-100 text-danger-700'}`}
              title={record ? '' : t('va.assign.notFound')}>
              {input}
              <button type="button" aria-label={t('common.delete')} onClick={() => setQueue((q) => q.filter((c) => c !== input))}><X size={11} /></button>
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" disabled={busy || total === 0} onClick={submit}>
          {t('va.assign.submit').replace('{n}', total)}
        </button>
        {canUnassign && (
          <button type="button" className="btn-secondary inline-flex items-center gap-1" disabled={busy || total === 0} onClick={unassign}>
            <UserMinus size={14} /> {t('va.assign.unassign')}
          </button>
        )}
      </div>

      {results.length > 0 && (
        <ul className="max-h-40 space-y-0.5 overflow-auto rounded-xl border border-warm-100 p-2 text-xs">
          {results.map((r) => (
            <li key={r.obc} className={r.ok ? 'text-success-700' : 'text-danger-700'}>
              <span className="font-mono font-semibold">{r.obc}</span>: <ResultMessage t={t} result={r} />
            </li>
          ))}
        </ul>
      )}

      {workload.some((w) => w.asignadas > 0) && (
        <div className="border-t border-warm-100 pt-2">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-warm-500">{t('va.workload.title')}</p>
          <ul className="flex flex-wrap gap-2 text-xs">
            {workload.filter((w) => w.asignadas > 0).map((w) => (
              <li key={w.id} className="rounded-xl bg-warm-50 px-2.5 py-1" title={w.obcs.join(', ')}>
                <b>{w.nombre}</b> · {t('va.workload.line').replace('{a}', w.asignadas)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
