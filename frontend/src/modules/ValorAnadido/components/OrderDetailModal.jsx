import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle, BarChart3, Boxes, Check, CheckCircle2, ClipboardList, Clock, Copy, Hash, PackageSearch,
  RotateCcw, ScanBarcode, Tag, Truck, User, UserCheck, Users,
} from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import LoadingSpinner from '../../../core/components/common/LoadingSpinner'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { fmtDate, fmtDateTime } from '../../../core/utils/dateFormat'
import { addOrderNote, getOrderEvents } from '../services/valorAnadidoService'
import LabelConfigForm from './LabelConfigForm'
import HistoryList from './HistoryList'
import AnomalySection, { canMarkAnomaly } from './AnomalySection'
import { partialText } from '../utils/etiquetado'
import { apiErrorText } from '../utils/apiError'

const TONES = {
  warm: 'border-warm-100/80 bg-white/85 text-warm-500',
  primary: 'border-primary-100/80 bg-primary-50/55 text-primary-600',
  accent: 'border-accent-100/80 bg-accent-50/55 text-accent-600',
  success: 'border-success-100/80 bg-success-50/55 text-success-600',
}

/** Mismo bloque con icono que el detalle de orden de Surtido. */
function InfoBlock({ icon: Icon, label, value, tone = 'warm', mono = false }) {
  return (
    <div className={`rounded-2xl border px-3 py-3 shadow-[0_12px_24px_-24px_rgba(15,23,42,0.4)] ${TONES[tone]}`}>
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white shadow-sm"><Icon className="h-4 w-4" /></div>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] opacity-70">{label}</p>
          <p className={`mt-1 truncate text-xs font-bold text-warm-800 ${mono ? 'font-mono' : ''}`} title={String(value || '')}>{value || '—'}</p>
        </div>
      </div>
    </div>
  )
}

/** Tarjeta de seccion con la cabecera de Surtido: icono, titulo en mayusculas y linea inferior. */
function Section({ icon: Icon, title, tone = 'primary', badge, children }) {
  const color = { primary: 'text-primary-600', accent: 'text-accent-600', danger: 'text-danger-600', warning: 'text-warning-600' }[tone]
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center gap-2 border-b border-warm-100 pb-2">
        <Icon size={13} className={`shrink-0 ${color}`} />
        <p className={`text-[10px] font-bold uppercase tracking-wider ${color}`}>{title}</p>
        {badge}
      </div>
      {children}
    </section>
  )
}

function Notes({ obc, notes, canAdd }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [text, setText] = useState('')
  const add = useMutation({
    mutationFn: () => addOrderNote(obc, text.trim()),
    onSuccess: () => { setText(''); qc.invalidateQueries({ queryKey: ['va-events', obc] }) },
    onError: (err) => toast.error(apiErrorText(err, t)),
  })
  return (
    <div>
      {canAdd && (
        <div className="mb-2 flex gap-2">
          <textarea rows={2} maxLength={500} className="input-field flex-1 text-sm" placeholder={t('va.detail.notePlaceholder')} aria-label={t('va.detail.notePlaceholder')}
            value={text} onChange={(e) => setText(e.target.value)} />
          <button type="button" className="btn-secondary self-start text-xs" disabled={!text.trim() || add.isPending} onClick={() => add.mutate()}>{t('va.detail.addNote')}</button>
        </div>
      )}
      {notes.length === 0 ? <p className="text-xs text-warm-400">{t('va.detail.noNotes')}</p> : (
        <ul className="space-y-1.5">
          {notes.map((n) => (
            <li key={n.id} className="rounded-lg bg-warning-50 px-3 py-2 text-xs">
              <p className="whitespace-pre-wrap text-warm-800">{n.reason}</p>
              <p className="mt-0.5 text-[10px] text-warm-400">{n.actor_nombre || '—'} · {fmtDateTime(n.created_at)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Titulo como en Surtido: solo el numero de orden en mono y el boton de copiar con confirmacion. */
function ObcTitle({ obc }) {
  const [copied, setCopied] = useState(false)
  const copy = () => navigator.clipboard.writeText(obc).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })
  return (
    <span className="flex items-center gap-2">
      <span className="font-mono font-black text-warm-900">{obc}</span>
      <button type="button" onClick={copy} aria-label={obc} className="shrink-0 rounded-md p-1 text-warm-300 transition-colors hover:text-primary-600">
        {copied ? <Check size={14} className="text-success-600" /> : <Copy size={14} />}
      </button>
    </span>
  )
}

/**
 * Detalle de una orden con el orden de Surtido: informacion general arriba, luego lo que se etiqueta,
 * notas e historial, y la anormalidad al final. Las acciones (incluida marcar anormalidad) van en el pie.
 */
export default function OrderDetailModal({ row, can, onClose, onReopen, onMembers }) {
  const { t } = useI18nStore()
  const [markingAnomaly, setMarkingAnomaly] = useState(false)
  const { data, isLoading } = useQuery({ queryKey: ['va-events', row?.obc], queryFn: () => getOrderEvents(row.obc), enabled: !!row })
  if (!row) return null
  const { record } = row
  const events = data?.data ?? []
  const notes = events.filter((e) => e.action === 'note')
  const showMark = canMarkAnomaly(row, can.complete) && !markingAnomaly
  const footer = (
    <div className="flex w-full flex-wrap items-center gap-2">
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {can.reassign && row.vaState === 'assigned' && <button type="button" className="btn-secondary inline-flex items-center gap-1.5 text-xs" onClick={() => onMembers(row)}><Users size={13} /> {t('va.members.title')}</button>}
        {can.reopen && row.vaState === 'completed' && <button type="button" className="btn-secondary inline-flex items-center gap-1.5 text-xs" onClick={() => onReopen(row.obc)}><RotateCcw size={13} /> {t('va.reopen')}</button>}
        {showMark && (
          <button type="button" className="btn-ghost inline-flex items-center gap-1.5 border-danger-200 text-xs text-danger-600 hover:bg-danger-50" onClick={() => setMarkingAnomaly(true)}>
            <AlertTriangle size={13} /> {t('va.anomaly.mark')}
          </button>
        )}
        <button type="button" className="btn-secondary text-xs" onClick={onClose}>{t('common.close')}</button>
      </div>
    </div>
  )
  const stateKey = row.anomaly && row.vaState !== 'completed' ? 'anomaly' : row.vaState
  const hasAnomalyBlock = Boolean(row.anomaly) || markingAnomaly
  return (
    <Modal isOpen onClose={onClose} title={<ObcTitle obc={row.obc} />} icon={PackageSearch} size="xl" footer={footer}>
      <div className="space-y-4">
        <Section icon={ClipboardList} title={t('va.detail.general')}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <InfoBlock icon={Truck} label={t('va.col.destino')} value={record.receiverName} />
            <InfoBlock icon={Clock} label={t('va.col.delivery')} value={fmtDate(record.outboundTime || record.expectedTime)} tone="primary" />
            <InfoBlock icon={Boxes} label={t('va.col.boxes')} value={row.cajas} tone="primary" />
            <InfoBlock icon={Truck} label={t('va.detail.channel')} value={record.logisticsChannel} />
            <InfoBlock icon={Hash} label={t('va.detail.oldLabel')} value={record.thirdOrderNo || record.fbaShipmentId} tone="accent" mono />
            <InfoBlock icon={BarChart3} label={t('va.detail.newLabel')} value={record.logisticsTrackNo} tone="accent" mono />
            <InfoBlock icon={ScanBarcode} label={t('va.col.surtido')} value={t(`surtido.ordenes.status.${row.surtidoStatus}`)} />
            <InfoBlock icon={Tag} label={t('va.col.etiquetado')} value={[t(`va.state.${stateKey}`), partialText(t, row.descuento)].filter(Boolean).join(' · ')} tone={row.vaState === 'completed' ? 'success' : 'primary'} />
            <InfoBlock icon={User} label={t('va.col.operator')} value={row.operatorLabel} />
            <InfoBlock icon={UserCheck} label={t('va.col.assigned')} value={row.assignedAt && fmtDateTime(row.assignedAt)} />
            <InfoBlock icon={CheckCircle2} label={t('va.col.completed')} value={row.completedAt && fmtDateTime(row.completedAt)} tone={row.completedAt ? 'success' : 'warm'} />
            <InfoBlock icon={Truck} label={t('va.col.despacho')} value={t(`va.despacho.${row.dispatch ?? 'none'}`)} />
          </div>
          {record.remark && (
            <div className="mt-3 rounded-2xl border border-warning-100/80 bg-warning-50/55 px-3 py-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-warning-600/75">{t('va.detail.remark')}</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm font-semibold text-warm-800">{record.remark}</p>
            </div>
          )}
        </Section>

        <Section icon={Tag} title={t('va.detail.config')} tone="accent">
          <LabelConfigForm key={`${row.obc}-${row.va?.updated_at ?? ''}`} row={row} canEdit={can.reassign} />
        </Section>

        {isLoading ? <LoadingSpinner /> : (
          <div className="grid gap-4 lg:grid-cols-2">
            <Section icon={ClipboardList} title={t('va.detail.notes')} tone="warning"
              badge={notes.length > 0 ? <span className="rounded-full bg-warning-100 px-1.5 text-[10px] text-warning-700">{notes.length}</span> : null}>
              <Notes obc={row.obc} notes={notes} canAdd={can.complete} />
            </Section>
            <Section icon={Clock} title={t('va.history.title')}>
              <div className="max-h-56 overflow-y-auto"><HistoryList events={events.filter((e) => e.action !== 'note')} /></div>
            </Section>
          </div>
        )}

        {hasAnomalyBlock && (
          <Section icon={AlertTriangle} title={t('va.anomaly.title')} tone="danger">
            <AnomalySection row={row} canResolve={can.resolve} open={markingAnomaly} onClose={() => setMarkingAnomaly(false)} />
          </Section>
        )}
      </div>
    </Modal>
  )
}
