import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { reopenOrder } from '../services/valorAnadidoService'
import { resultText } from './ResultMessage'

export default function ReopenModal({ obc, onClose }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [reason, setReason] = useState('')
  const mut = useMutation({
    mutationFn: () => reopenOrder(obc, reason.trim()),
    onSuccess: (res) => {
      const [r] = res.data.results
      if (r.ok) { toast.success(resultText(t, r)); qc.invalidateQueries({ queryKey: ['va-overview'] }); onClose() } else toast.error(resultText(t, r))
    },
    onError: () => toast.error(t('toast.error')),
  })
  return (
    <Modal isOpen={!!obc} onClose={onClose} title={`${t('va.reopen.title')} ${obc ?? ''}`} icon={RotateCcw}
      footer={<button type="button" className="btn-primary" disabled={!reason.trim() || mut.isPending} onClick={() => mut.mutate()}>{t('va.reopen.submit')}</button>}>
      <p className="mb-2 text-xs text-warm-600">{t('va.reopen.warn')}</p>
      <label className="text-xs font-semibold text-warm-700" htmlFor="va-reopen-reason">{t('va.reopen.reason')}</label>
      <textarea id="va-reopen-reason" rows={3} maxLength={500} className="input-field mt-1 w-full" value={reason} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  )
}
