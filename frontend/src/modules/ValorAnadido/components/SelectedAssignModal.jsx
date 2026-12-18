import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { UserCheck } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { assignOrders } from '../services/valorAnadidoService'
import { orderPayload } from '../utils/etiquetado'
import AssigneePicker, { emptyAssignee, assigneeIsEmpty, toApiAssignee } from './AssigneePicker'
import BulkResults from './BulkResults'
import { apiErrorText } from '../utils/apiError'

/** Asignacion directa de las ordenes ya seleccionadas en la tabla: solo falta elegir a quien. */
export default function SelectedAssignModal({ rows, operators, teams, onClose, onDone }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [assignee, setAssignee] = useState(emptyAssignee)
  const [results, setResults] = useState(null)

  const assign = useMutation({
    mutationFn: () => assignOrders(rows.map((r) => orderPayload(r.record, r.va)), toApiAssignee(assignee)),
    onSuccess: (res) => {
      const list = res.data.results
      const ok = list.filter((r) => r.ok).length
      toast.success(t('va.assign.done').replace('{ok}', ok).replace('{bad}', list.length - ok))
      qc.invalidateQueries({ queryKey: ['va-overview'] })
      if (ok === list.length) onDone()
      else setResults(list)
    },
    onError: (err) => toast.error(apiErrorText(err, t)),
  })

  const footer = (
    <div className="flex w-full justify-end gap-2">
      <button type="button" className="btn-secondary text-xs" onClick={results ? onDone : onClose}>{t(results ? 'common.close' : 'common.cancel')}</button>
      {!results && (
        <button type="button" className="btn-primary text-xs" disabled={assigneeIsEmpty(assignee) || assign.isPending} onClick={() => assign.mutate()}>
          {t('va.assign.submit').replace('{n}', rows.length)}
        </button>
      )}
    </div>
  )
  return (
    <Modal isOpen onClose={results ? onDone : onClose} title={t('va.bulk.assignTitle').replace('{n}', rows.length)} icon={UserCheck} size="lg" footer={footer}>
      <div className="space-y-3">
        <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">
          {rows.map((r) => <span key={r.obc} className="rounded-full bg-warm-100 px-2 py-0.5 font-mono text-[11px] text-warm-700">{r.obc}</span>)}
        </div>
        {results ? <BulkResults results={results} /> : <AssigneePicker operators={operators} teams={teams} value={assignee} onChange={setAssignee} />}
      </div>
    </Modal>
  )
}
