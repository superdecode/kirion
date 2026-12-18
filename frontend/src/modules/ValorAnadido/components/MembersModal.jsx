import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Users } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { updateMembers } from '../services/valorAnadidoService'
import AssigneePicker, { emptyAssignee } from './AssigneePicker'
import { resultText } from './ResultMessage'

/** Ajusta los integrantes de UNA orden asignada (alguien falto o se sumo). No toca el equipo guardado. */
export default function MembersModal({ row, operators, onClose }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [value, setValue] = useState(emptyAssignee)
  const [reason, setReason] = useState('')
  useEffect(() => { if (row) setValue({ operatorIds: row.members.map((m) => m.id), teamId: null }); setReason('') }, [row])
  const mut = useMutation({
    mutationFn: () => updateMembers(row.obc, value.operatorIds, reason.trim() || undefined),
    onSuccess: (res) => {
      const [r] = res.data.results
      if (r.ok) { toast.success(resultText(t, r)); qc.invalidateQueries({ queryKey: ['va-overview'] }); onClose() } else toast.error(resultText(t, r))
    },
    onError: () => toast.error(t('toast.error')),
  })
  return (
    <Modal isOpen={!!row} onClose={onClose} title={`${t('va.members.title')} ${row?.obc ?? ''}`} icon={Users}
      footer={<button type="button" className="btn-primary" disabled={value.operatorIds.length === 0 || mut.isPending} onClick={() => mut.mutate()}>{t('va.members.save')}</button>}>
      <AssigneePicker operators={operators} teams={[]} value={value} onChange={setValue} />
      <label className="mt-3 block text-xs font-semibold text-warm-700" htmlFor="va-members-reason">{t('va.members.reason')}</label>
      <input id="va-members-reason" className="input-field mt-1 w-full" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  )
}
