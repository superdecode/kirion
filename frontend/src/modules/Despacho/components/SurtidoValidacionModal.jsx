import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Boxes, Check, Route, ClipboardList, Clock, Copy, MapPin, ScanBarcode, Search, ShieldAlert, User, CalendarClock, CheckCircle2 } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import LoadingSpinner from '../../../core/components/common/LoadingSpinner'
import StatusPill from '../../../core/components/common/StatusPill'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { fmtDate, fmtTimeShort } from '../../../core/utils/dateFormat'
import { codeKeys, displayCode, hasKey, keySet } from '../utils/boxCodes'
import { getOutboundDetail } from '../../WmsHub/services/googleSheetsService'
import { getSurtidoValidacion } from '../services/despachoService'

const REASON_CLS = {
  not_found: 'bg-danger-100 text-danger-700',
  ambiguous: 'bg-warning-100 text-warning-700',
  already_validated: 'bg-primary-100 text-primary-700',
  duplicate: 'bg-warm-100 text-warm-600',
  unexpected: 'bg-warning-100 text-warning-700',
}
const OK_CLS = 'bg-success-100 text-success-700'
const PENDING_CLS = 'bg-warm-100 text-warm-500'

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
    accent: 'border-accent-100/80 bg-accent-50/55 text-accent-600',
  }[tone]
  return (
    <div className={`rounded-xl border px-2.5 py-2 ${toneCls}`}>
      <div className="flex items-center gap-2.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white shadow-sm"><Icon className="h-4 w-4" /></div>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[10px] font-semibold uppercase leading-tight tracking-[0.06em] opacity-70">{label}</p>
          <div className="mt-0.5 truncate text-sm font-bold text-warm-800">{value ?? '—'}</div>
        </div>
      </div>
    </div>
  )
}

const matches = (q, ...values) => !q || values.some((v) => String(v ?? '').toLowerCase().includes(q))
/** Fecha en una linea y hora en la siguiente. */
function DateStack({ value, large = false }) {
  if (!value) return <span className="text-warm-300">—</span>
  return (
    <span className="block leading-tight">
      <span className={`block font-semibold text-warm-800 ${large ? 'text-sm' : ''}`}>{fmtDate(value)}</span>
      <span className={`block text-warm-400 ${large ? 'text-xs' : 'text-[10px]'}`}>{fmtTimeShort(value)}</span>
    </span>
  )
}

const TH = 'table-header !px-3 !py-2 !text-[11px]'
const TD = 'table-cell !px-3 !py-1.5 !text-[12px]'

/**
 * Detalle de una orden desde Despacho. Por defecto muestra la validacion de Surtido (fecha, persona, ubicacion, caja);
 * "Sistema" lista las cajas de la orden segun el sistema y si ya se registraron en Despacho, para ver las pendientes.
 */
export default function SurtidoValidacionModal({ obc, despachoCodes = [], onClose }) {
  const { t } = useI18nStore()
  const [tab, setTab] = useState('validation')
  const [query, setQuery] = useState('')
  const [onlyPending, setOnlyPending] = useState(false)

  const surtido = useQuery({ queryKey: ['desp-surtido-validacion', obc], queryFn: () => getSurtidoValidacion(obc), enabled: !!obc, staleTime: 30_000 })
  const system = useQuery({ queryKey: ['desp-system-boxes', obc], queryFn: () => getOutboundDetail(obc), enabled: !!obc, staleTime: 5 * 60_000 })

  const validations = surtido.data?.data?.validations ?? []
  const rejections = surtido.data?.data?.rejections ?? []
  const packages = system.data?.data?.packageList ?? []
  const rastreo = surtido.data?.data?.rastreo ?? null

  const surtidoKeys = useMemo(() => keySet(validations.map((r) => r.code)), [validations])
  const despachoKeys = useMemo(() => keySet(despachoCodes), [despachoCodes])
  const rastreoKeys = useMemo(() => {
    const map = new Map()
    for (const item of rastreo?.cajas?.items ?? []) for (const key of codeKeys(item.code)) map.set(key, item.estado)
    return map
  }, [rastreo])
  const boxes = useMemo(() => packages.map((p, i) => {
    const code = p.customizeCode || p.boxCode || p.code || ''
    const surtido = hasKey(surtidoKeys, code)
    // Si Surtido no la tiene validada pero la orden esta en Rastreo, se muestra el estatus de Rastreo.
    const rastreoEstado = surtido || !rastreo ? null : (codeKeys(code).map((k) => rastreoKeys.get(k)).find(Boolean) ?? rastreo.estado)
    return { id: `${i}-${code}`, n: i + 1, code, type: p.boxType || p.type || '', surtido, rastreoEstado, despacho: hasKey(despachoKeys, code) }
  }), [packages, surtidoKeys, despachoKeys, rastreo, rastreoKeys])

  const q = query.trim().toLowerCase()
  const shownValidations = useMemo(() => validations.filter((r) => matches(q, displayCode(r.code), r.operator, r.location, r.tarima)), [validations, q])
  const shownRejections = useMemo(() => rejections.filter((r) => matches(q, displayCode(r.code), r.operator, r.tarima)), [rejections, q])
  const shownBoxes = useMemo(() => boxes.filter((b) => (!onlyPending || !b.despacho) && matches(q, b.code, b.type)), [boxes, onlyPending, q])

  const validatedTotal = validations.reduce((sum, r) => sum + (r.quantity || 1), 0)
  const first = validations.length ? validations[validations.length - 1].at : null
  const last = validations.length ? validations[0].at : null
  const registered = boxes.filter((b) => b.despacho).length
  if (!obc) return null

  const loading = surtido.isLoading
  const tabs = [
    ['validation', t('desp.surtidoVal.tab.validations'), ScanBarcode, validations.length],
    ['system', t('desp.surtidoVal.tab.system'), Boxes, boxes.length],
    ['rejections', t('desp.surtidoVal.tab.rejections'), ShieldAlert, rejections.length],
  ]
  return (
    <Modal isOpen onClose={onClose} title={<ObcTitle obc={obc} />} icon={ClipboardList} size="xl"
      footer={<button type="button" className="btn-secondary text-xs" onClick={onClose}>{t('common.close')}</button>}>
      {loading ? <LoadingSpinner /> : surtido.isError ? (
        <p role="alert" className="py-10 text-center text-xs text-danger-600">{t('desp.surtidoVal.error')}</p>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
            <InfoBlock icon={CalendarClock} label={t('desp.surtidoVal.firstValidation')} value={<DateStack value={first} large />} tone="primary" />
            <InfoBlock icon={Clock} label={t('desp.surtidoVal.lastValidation')} value={<DateStack value={last} large />} tone="primary" />
            <InfoBlock icon={Boxes} label={t('desp.surtidoVal.systemBoxes')} value={system.isLoading ? '…' : boxes.length} />
            <InfoBlock icon={CheckCircle2} label={t('desp.surtidoVal.validated')} value={validatedTotal} tone="success" />
            <InfoBlock icon={Route} label={t('desp.surtidoVal.rastreo')} tone={rastreo ? 'accent' : 'warm'}
              value={rastreo ? (
                <span className="block leading-tight">
                  <span className="block">{t(`desp.surtidoVal.rastreoEstado.${rastreo.estado}`) || rastreo.estado}</span>
                  <span className="block font-mono text-[10px] font-semibold text-warm-400">{rastreo.folio}</span>
                </span>
              ) : t('desp.surtidoVal.rastreoNone')} />
          </div>

          <div className="flex flex-wrap items-center gap-2 border-b border-warm-100">
            <div className="flex" role="tablist">
              {tabs.map(([key, label, Icon, count]) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
                  className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition-all ${
                    tab === key ? 'border-primary-500 text-primary-700' : 'border-transparent text-warm-400 hover:text-warm-600'}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                  <span className={`rounded-full px-1.5 text-[10px] ${key === 'rejections' && count > 0 ? 'bg-danger-100 text-danger-700' : 'bg-warm-100 text-warm-600'}`}>{count}</span>
                </button>
              ))}
            </div>
            <div className="relative mb-1 ml-auto w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-warm-300" />
              <input type="search" className="input-field w-full !py-1.5 pl-7 text-xs" placeholder={t('desp.surtidoVal.search')} aria-label={t('desp.surtidoVal.search')}
                value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
          </div>

          {tab === 'system' && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-warm-500">{t('desp.surtidoVal.registeredOf').replace('{a}', registered).replace('{b}', boxes.length)}</span>
              {rastreo && (
                <span className="text-xs text-warm-500">
                  {t('desp.surtidoVal.rastreo')}: {Object.entries(rastreo.cajas.by_estado).map(([k, n]) => `${t(`desp.surtidoVal.rastreoCaja.${k}`) || k} ${n}`).join(' · ')}
                </span>
              )}
              <button type="button" aria-pressed={onlyPending} onClick={() => setOnlyPending((v) => !v)}
                className={`ml-auto rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${
                  onlyPending ? 'border-warning-300 bg-warning-50 text-warning-700' : 'border-warm-200 text-warm-500 hover:bg-warm-50'}`}>
                {t('desp.surtidoVal.onlyPending')} ({boxes.length - registered})
              </button>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-warm-100">
            {tab === 'validation' && validations.length === 0 && (
              <div role="status" className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                <ScanBarcode className="h-8 w-8 text-warning-500" />
                <p className="text-sm font-bold text-warm-800">{t('desp.surtidoVal.notYetTitle')}</p>
                <p className="max-w-sm text-xs text-warm-500">{t('desp.surtidoVal.notYetBody').replace('{tab}', t('desp.surtidoVal.tab.system'))}</p>
              </div>
            )}

            {tab === 'validation' && validations.length > 0 && (
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 border-b border-warm-100 bg-warm-50">
                  <tr>
                    <th className={TH}>{t('desp.surtidoVal.col.date')}</th><th className={TH}>{t('desp.surtidoVal.col.person')}</th>
                    <th className={TH}>{t('desp.surtidoVal.col.location')}</th><th className={TH}>{t('desp.surtidoVal.col.box')}</th>
                    <th className={`${TH} text-right`}>{t('desp.surtidoVal.col.qty')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-warm-50">
                  {shownValidations.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-warm-300">{t('desp.surtidoVal.empty')}</td></tr>}
                  {shownValidations.map((r) => (
                    <tr key={r.id} className="table-row">
                      <td className={`${TD} whitespace-nowrap tabular-nums`}><DateStack value={r.at} /></td>
                      <td className={TD}><span className="flex items-center gap-1.5 text-warm-700"><User size={10} className="shrink-0 text-warm-300" />{r.operator || '—'}</span></td>
                      <td className={TD}>{r.location ? <span className="flex items-center gap-1.5 font-semibold text-warm-700"><MapPin size={10} className="shrink-0 text-warm-300" />{r.location}</span> : <span className="text-warm-300">—</span>}</td>
                      <td className={`${TD} font-mono font-semibold text-warm-800`} title={r.code}>{displayCode(r.code)}</td>
                      <td className={`${TD} text-right font-semibold tabular-nums text-warm-700`}>{r.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {tab === 'system' && (system.isLoading ? <LoadingSpinner /> : (
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 border-b border-warm-100 bg-warm-50">
                  <tr>
                    <th className={`${TH} w-10`}>#</th><th className={TH}>{t('desp.surtidoVal.col.box')}</th><th className={TH}>{t('desp.surtidoVal.col.type')}</th>
                    <th className={TH}>{t('desp.surtidoVal.col.surtido')}</th><th className={TH}>{t('desp.surtidoVal.col.despacho')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-warm-50">
                  {shownBoxes.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-warm-300">{system.isError ? t('desp.surtidoVal.systemError') : t('desp.surtidoVal.emptySystem')}</td></tr>}
                  {shownBoxes.map((b) => (
                    <tr key={b.id} className="table-row">
                      <td className={`${TD} tabular-nums text-warm-400`}>{b.n}</td>
                      <td className={`${TD} font-mono font-semibold text-warm-800`}>{b.code || '—'}</td>
                      <td className={`${TD} text-warm-500`}>{b.type || '—'}</td>
                      <td className={TD}>
                        {b.surtido ? <StatusPill className={OK_CLS}>{t('desp.surtidoVal.status.validated')}</StatusPill>
                          : b.rastreoEstado ? <StatusPill className="bg-accent-100 text-accent-700">{t('desp.surtidoVal.rastreo')}: {t(`desp.surtidoVal.rastreoCaja.${b.rastreoEstado}`)}</StatusPill>
                          : <StatusPill className={PENDING_CLS}>{t('desp.surtidoVal.status.pending')}</StatusPill>}
                      </td>
                      <td className={TD}><StatusPill className={b.despacho ? OK_CLS : 'bg-warning-100 text-warning-700'}>{t(b.despacho ? 'desp.surtidoVal.status.registered' : 'desp.surtidoVal.status.pending')}</StatusPill></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

            {tab === 'rejections' && (
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 border-b border-warm-100 bg-warm-50">
                  <tr>
                    <th className={TH}>{t('desp.surtidoVal.col.date')}</th><th className={TH}>{t('desp.surtidoVal.col.person')}</th><th className={TH}>{t('desp.surtidoVal.col.reason')}</th>
                    <th className={TH}>{t('desp.surtidoVal.col.box')}</th><th className={TH}>{t('desp.surtidoVal.col.tarima')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-warm-50">
                  {shownRejections.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-warm-300">{t('desp.surtidoVal.emptyRejections')}</td></tr>}
                  {shownRejections.map((r) => (
                    <tr key={r.id} className="table-row">
                      <td className={`${TD} whitespace-nowrap tabular-nums`}><DateStack value={r.at} /></td>
                      <td className={`${TD} text-warm-700`}>{r.operator || '—'}</td>
                      <td className={TD}><StatusPill className={REASON_CLS[r.reason] ?? REASON_CLS.duplicate}>{t(`desp.surtidoVal.reason.${r.reason}`)}</StatusPill></td>
                      <td className={`${TD} font-mono font-semibold text-warm-800`} title={r.code}>{displayCode(r.code)}</td>
                      <td className={`${TD} text-warm-500`}>{r.tarima || '—'}</td>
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
