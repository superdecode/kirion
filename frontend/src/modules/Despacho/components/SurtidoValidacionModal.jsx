import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, ClipboardList, Copy, Clock, MapPin, ScanBarcode, Search, ShieldAlert, User, Users } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import LoadingSpinner from '../../../core/components/common/LoadingSpinner'
import StatusPill from '../../../core/components/common/StatusPill'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { fmtDateTime } from '../../../core/utils/dateFormat'
import { getSurtidoValidacion } from '../services/despachoService'

const REASON_CLS = {
  not_found: 'bg-danger-100 text-danger-700',
  ambiguous: 'bg-warning-100 text-warning-700',
  already_validated: 'bg-primary-100 text-primary-700',
  duplicate: 'bg-warm-100 text-warm-600',
  unexpected: 'bg-warning-100 text-warning-700',
}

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

function InfoBlock({ icon: Icon, label, value, tone = 'warm' }) {
  const toneCls = {
    warm: 'border-warm-100/80 bg-white/85 text-warm-500',
    primary: 'border-primary-100/80 bg-primary-50/55 text-primary-600',
    success: 'border-success-100/80 bg-success-50/55 text-success-600',
    danger: 'border-danger-100/80 bg-danger-50/55 text-danger-600',
  }[tone]
  return (
    <div className={`rounded-2xl border px-3 py-3 shadow-[0_12px_24px_-24px_rgba(15,23,42,0.4)] ${toneCls}`}>
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white shadow-sm"><Icon className="h-4 w-4" /></div>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] opacity-70">{label}</p>
          <p className="mt-1 truncate text-xs font-bold text-warm-800" title={String(value ?? '')}>{value ?? '—'}</p>
        </div>
      </div>
    </div>
  )
}

/** Algunas etiquetas se escanean como JSON: se muestra el identificador y no el texto completo. */
export function displayCode(raw) {
  const text = String(raw ?? '')
  if (!text.startsWith('{')) return text
  try {
    const parsed = JSON.parse(text)
    return String(parsed.id ?? parsed.reference_id ?? text)
  } catch { return text }
}

const matches = (row, q) => !q || [displayCode(row.code), row.code, row.operator, row.location, row.tarima].some((v) => String(v ?? '').toLowerCase().includes(q))
const when = (v) => (v ? fmtDateTime(v) : '—')

/**
 * Registros de validacion de Surtido de una orden, consultados desde Despacho:
 * pestana de validaciones (fecha, persona, ubicacion, caja) y pestana de rechazos, con buscador.
 */
export default function SurtidoValidacionModal({ obc, onClose }) {
  const { t } = useI18nStore()
  const [tab, setTab] = useState('validations')
  const [query, setQuery] = useState('')
  const { data, isLoading, isError } = useQuery({
    queryKey: ['desp-surtido-validacion', obc], queryFn: () => getSurtidoValidacion(obc), enabled: !!obc, staleTime: 30_000,
  })
  const validations = data?.data?.validations ?? []
  const rejections = data?.data?.rejections ?? []
  const q = query.trim().toLowerCase()
  const shownValidations = useMemo(() => validations.filter((r) => matches(r, q)), [validations, q])
  const shownRejections = useMemo(() => rejections.filter((r) => matches(r, q)), [rejections, q])
  const people = useMemo(() => new Set(validations.map((r) => r.operator).filter(Boolean)).size, [validations])
  const total = validations.reduce((sum, r) => sum + (r.quantity || 1), 0)
  const first = validations.length ? validations[validations.length - 1].at : null
  const last = validations.length ? validations[0].at : null
  if (!obc) return null

  const tabs = [
    ['validations', t('desp.surtidoVal.tab.validations'), ScanBarcode, validations.length],
    ['rejections', t('desp.surtidoVal.tab.rejections'), ShieldAlert, rejections.length],
  ]
  return (
    <Modal isOpen onClose={onClose} title={<ObcTitle obc={obc} />} icon={ClipboardList} size="xl"
      footer={<button type="button" className="btn-secondary text-xs" onClick={onClose}>{t('common.close')}</button>}>
      {isLoading ? <LoadingSpinner /> : isError ? (
        <p role="alert" className="py-10 text-center text-sm text-danger-600">{t('desp.surtidoVal.error')}</p>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <InfoBlock icon={ScanBarcode} label={t('desp.surtidoVal.validated')} value={total} tone="success" />
            <InfoBlock icon={ShieldAlert} label={t('desp.surtidoVal.rejected')} value={rejections.length} tone={rejections.length ? 'danger' : 'warm'} />
            <InfoBlock icon={Users} label={t('desp.surtidoVal.people')} value={people} />
            <InfoBlock icon={Clock} label={t('desp.surtidoVal.lastValidation')} value={when(last)} tone="primary" />
          </div>
          {first && <p className="-mt-1 text-[11px] text-warm-400">{t('desp.surtidoVal.firstValidation')}: {when(first)}</p>}

          <div className="flex flex-wrap items-center gap-3 border-b border-warm-100">
            <div className="flex" role="tablist">
              {tabs.map(([key, label, Icon, count]) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
                  className={`-mb-px flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-xs font-semibold transition-all ${
                    tab === key ? 'border-primary-500 text-primary-700' : 'border-transparent text-warm-400 hover:text-warm-600'}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                  <span className={`rounded-full px-1.5 text-[10px] ${key === 'rejections' && count > 0 ? 'bg-danger-100 text-danger-700' : 'bg-warm-100 text-warm-600'}`}>{count}</span>
                </button>
              ))}
            </div>
            <div className="relative ml-auto mb-1.5 w-full sm:w-72">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-warm-300" />
              <input type="search" className="input-field w-full pl-8 text-sm" placeholder={t('desp.surtidoVal.search')} aria-label={t('desp.surtidoVal.search')}
                value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-warm-100">
            {tab === 'validations' ? (
              <table className="w-full text-xs">
                <thead className="sticky top-0 border-b border-warm-100 bg-warm-50">
                  <tr>
                    <th className="table-header">{t('desp.surtidoVal.col.date')}</th>
                    <th className="table-header">{t('desp.surtidoVal.col.person')}</th>
                    <th className="table-header">{t('desp.surtidoVal.col.location')}</th>
                    <th className="table-header">{t('desp.surtidoVal.col.box')}</th>
                    <th className="table-header text-right">{t('desp.surtidoVal.col.qty')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-warm-50">
                  {shownValidations.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-warm-300">{t('desp.surtidoVal.empty')}</td></tr>}
                  {shownValidations.map((r) => (
                    <tr key={r.id} className="table-row">
                      <td className="table-cell whitespace-nowrap tabular-nums text-warm-600">{when(r.at)}</td>
                      <td className="table-cell"><span className="flex items-center gap-1.5 text-warm-700"><User size={11} className="shrink-0 text-warm-300" />{r.operator || '—'}</span></td>
                      <td className="table-cell">{r.location ? <span className="flex items-center gap-1.5 font-semibold text-warm-700"><MapPin size={11} className="shrink-0 text-warm-300" />{r.location}</span> : <span className="text-warm-300">—</span>}</td>
                      <td className="table-cell font-mono font-semibold text-warm-800" title={r.code}>{displayCode(r.code)}</td>
                      <td className="table-cell text-right font-semibold tabular-nums text-warm-700">{r.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-xs">
                <thead className="sticky top-0 border-b border-warm-100 bg-warm-50">
                  <tr>
                    <th className="table-header">{t('desp.surtidoVal.col.date')}</th>
                    <th className="table-header">{t('desp.surtidoVal.col.person')}</th>
                    <th className="table-header">{t('desp.surtidoVal.col.reason')}</th>
                    <th className="table-header">{t('desp.surtidoVal.col.box')}</th>
                    <th className="table-header">{t('desp.surtidoVal.col.tarima')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-warm-50">
                  {shownRejections.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-warm-300">{t('desp.surtidoVal.emptyRejections')}</td></tr>}
                  {shownRejections.map((r) => (
                    <tr key={r.id} className="table-row">
                      <td className="table-cell whitespace-nowrap tabular-nums text-warm-600">{when(r.at)}</td>
                      <td className="table-cell text-warm-700">{r.operator || '—'}</td>
                      <td className="table-cell"><StatusPill className={REASON_CLS[r.reason] ?? REASON_CLS.duplicate}>{t(`desp.surtidoVal.reason.${r.reason}`)}</StatusPill></td>
                      <td className="table-cell font-mono font-semibold text-warm-800" title={r.code}>{displayCode(r.code)}</td>
                      <td className="table-cell text-warm-500">{r.tarima || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
