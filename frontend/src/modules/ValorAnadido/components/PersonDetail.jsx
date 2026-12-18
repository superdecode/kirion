import { useQuery } from '@tanstack/react-query'
import { User } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import LoadingSpinner from '../../../core/components/common/LoadingSpinner'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { fmtDateTime } from '../../../core/utils/dateFormat'
import { getPersonOrders } from '../services/valorAnadidoService'
import { formatCredit } from '../utils/productivity'

/** Detalle de las ordenes de una persona en el periodo: tipo, con quien y cuanto se le acredita. */
export default function PersonDetail({ person, from, to, onClose }) {
  const { t } = useI18nStore()
  const { data, isLoading } = useQuery({
    queryKey: ['va-person', person?.operador_id, from, to],
    queryFn: () => getPersonOrders(person.operador_id, from, to),
    enabled: !!person,
  })
  const rows = data?.data ?? []
  const dash = t('va.prod.noData')
  return (
    <Modal isOpen={!!person} onClose={onClose} icon={User} size="lg" title={t('va.prod.detail').replace('{name}', person?.nombre ?? '')}>
      {isLoading ? <LoadingSpinner /> : (
        <table className="w-full text-xs">
          <thead className="sticky top-0 border-b border-warm-100 bg-warm-50">
            <tr>{['va.prod.detail.order', 'va.prod.detail.completed', 'va.prod.detail.kind', 'va.prod.detail.with', 'va.prod.metric.ordenes', 'va.prod.metric.cajas', 'va.prod.metric.piezas'].map((k) => <th key={k} className="table-header">{t(k)}</th>)}</tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-warm-400">{t('va.prod.empty')}</td></tr>}
            {rows.map((r) => (
              <tr key={r.outbound_order_no} className="border-b border-warm-50">
                <td className="px-3 py-2 font-mono font-semibold text-primary-700">{r.outbound_order_no}</td>
                <td className="px-3 py-2">{fmtDateTime(r.completed_at)}</td>
                <td className="px-3 py-2">{r.n > 1 ? (r.team_nombre ? `${t('va.team')} (${r.team_nombre})` : t('va.shared')) : t('va.individual')}</td>
                <td className="px-3 py-2">{r.con || '—'}</td>
                <td className="px-3 py-2">{formatCredit(r.ordenes)}</td>
                <td className="px-3 py-2">{formatCredit(r.cajas) ?? dash}</td>
                <td className="px-3 py-2">{formatCredit(r.piezas) ?? dash}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  )
}
