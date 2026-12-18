import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Activity, Calendar, CheckCircle, ChevronLeft, ChevronRight, Download, Search, Tags, TrendingUp, Users } from 'lucide-react'
import Header from '../../../core/components/layout/Header'
import LoadingSpinner from '../../../core/components/common/LoadingSpinner'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { getToday } from '../../../core/utils/dateFormat'
import { getProductivity, getSummary } from '../services/valorAnadidoService'
import {
  METRICS, TREND_METRICS, formatCredit, shortDay, weekStart, weekEnd, addDaysKey, sortPeople, dayValue, weekValue,
  dayExportRows, weekExportRows, summaryExportRows, peopleExportRows,
} from '../utils/productivity'
import PersonDetail from '../components/PersonDetail'
import WeekTable from '../components/WeekTable'
import SummaryTable from '../components/SummaryTable'
import { KpiCard, CardTitle, CreditChart, Ranking } from '../components/ProductivityWidgets'
import { apiErrorText } from '../utils/apiError'

const chipCls = (on) => `rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-200 ${
  on ? 'bg-primary-600 text-white shadow-glow' : 'bg-warm-100 text-warm-600 hover:bg-warm-200 hover:text-warm-700'}`

const DATE_CLS = 'rounded-lg border border-warm-200 px-2.5 py-1.5 text-xs outline-none focus:border-primary-400'

function presetsFor(today) {
  return [
    { key: 'today', label: 'common.today', view: 'day', date: today },
    { key: 'yesterday', label: 'common.yesterday', view: 'day', date: addDaysKey(today, -1) },
    { key: 'thisWeek', label: 'common.thisWeek', view: 'week', date: today },
    { key: 'lastWeek', label: 'common.lastWeek', view: 'week', date: addDaysKey(today, -7) },
  ]
}

export default function Productividad() {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const today = getToday()
  const [view, setView] = useState('day')
  const [date, setDate] = useState(today)
  const [metric, setMetric] = useState('ordenes')
  const [search, setSearch] = useState('')
  const [person, setPerson] = useState(null)
  const [trend, setTrend] = useState('etiquetas')
  const [custom, setCustom] = useState({ from: addDaysKey(today, -29), to: today })

  const isWeek = view === 'week'
  const isCustom = view === 'custom'
  const range = isCustom ? custom : isWeek ? { from: weekStart(date), to: weekEnd(date) } : { from: date, to: date }
  // La tabla resumen muestra los ultimos siete dias, salvo que se elija semana o un rango.
  const span = view === 'day' ? { from: addDaysKey(date, -6), to: date } : range

  const people7 = useQuery({
    queryKey: ['va-productivity', view, isWeek ? weekStart(date) : date],
    queryFn: () => getProductivity(view, date), staleTime: 15 * 1000, enabled: !isCustom,
  })
  const summaryQuery = useQuery({
    queryKey: ['va-summary', span.from, span.to],
    queryFn: () => getSummary(span.from, span.to), staleTime: 15 * 1000, retry: 0,
  })
  const body = isCustom ? null : people7.data?.data
  const summary = summaryQuery.data?.data
  const presets = presetsFor(today)
  const active = isCustom ? null : presets.find((p) => p.view === view && (isWeek ? weekStart(p.date) === range.from : p.date === date))
  const rangeLabel = active ? t(active.label) : `${shortDay(range.from)}${range.from === range.to ? '' : ` - ${shortDay(range.to)}`}`
  const stats = summary ? (view === 'day' ? summary.days.find((d) => d.date === date) : summary.total) : null

  const show = (v) => formatCredit(v) ?? '—'
  const people = useMemo(() => {
    if (isCustom) return sortPeople(summary?.people ?? [], { search, metric: 'ordenes', valueOf: dayValue })
    if (!body) return []
    return isWeek
      ? sortPeople(body.people, { search, metric, valueOf: weekValue })
      : sortPeople(body.people, { search, metric: 'ordenes', valueOf: dayValue })
  }, [isCustom, summary, body, isWeek, search, metric])

  const rankMetric = t(`va.prod.metric.${isWeek ? metric : 'ordenes'}`).toLowerCase()
  const ranking = people
    .filter((p) => (isWeek ? p.total.ordenes > 0 : p.ordenes > 0 || p.asignadas > 0))
    .map((p) => ({
      id: p.operador_id, person: p, nombre: p.nombre, unit: rankMetric,
      value: show(isWeek ? p.total[metric] : p.ordenes),
      detail: isCustom ? `${t('va.summary.etiquetas')}: ${show(p.etiquetas)}`
        : isWeek ? `${t('va.prod.metric.cajas')}: ${show(p.total.cajas)}`
          : `${p.individuales} ${t('va.prod.individual').toLowerCase()} · ${p.equipo} ${t('va.prod.shared').toLowerCase()} · ${p.asignadas} ${t('va.prod.pendingShort').toLowerCase()}`,
    }))

  const chart = (summary?.days ?? []).map((d) => ({ etiqueta: shortDay(d.date), valor: Number(formatCredit(d[trend]) ?? 0) }))

  const doExport = async () => {
    try {
      const XLSX = await import('xlsx')
      const book = XLSX.utils.book_new()
      const add = (aoa, name) => XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(aoa), name)
      add(summaryExportRows(summary, t), t('va.summary.title'))
      if (isCustom) add(peopleExportRows(people, t), t('va.prod.ranking'))
      else if (body) add(isWeek ? weekExportRows({ ...body, people }, metric, t) : dayExportRows({ ...body, people }, t), t('va.prod.ranking'))
      XLSX.writeFile(book, `productividad-valor-anadido-${span.from}_${span.to}.xlsx`)
    } catch { toast.error(t('toast.error')) }
  }

  const actions = (
    <button type="button" className="btn-ghost inline-flex items-center gap-1.5 text-xs" disabled={!summary} onClick={doExport}>
      <Download size={14} /> {t('va.prod.export')}
    </button>
  )

  return (
    <div className="flex h-full flex-col">
      <Header title={t('va.prod.title')} subtitle={`${t('va.title')} · ${rangeLabel}`} actions={actions} />

      <div className="flex-1 overflow-y-auto">
        <div className="sticky top-0 z-[5] flex flex-wrap items-center gap-2 border-b border-warm-100 bg-white/80 px-6 py-3 backdrop-blur-lg">
          <Calendar className="h-4 w-4 shrink-0 text-warm-400" />
          {presets.map((p) => (
            <button key={p.key} type="button" aria-pressed={active?.key === p.key} className={chipCls(active?.key === p.key)}
              onClick={() => { setView(p.view); setDate(p.date) }}>{t(p.label)}</button>
          ))}
          <button type="button" aria-pressed={isCustom} className={chipCls(isCustom)} onClick={() => setView('custom')}>{t('common.customRange')}</button>
          {isCustom && (
            <>
              <input type="date" className={DATE_CLS} value={custom.from} max={custom.to} aria-label={t('va.filter.from')} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, from: e.target.value }))} />
              <span className="text-xs text-warm-300">→</span>
              <input type="date" className={DATE_CLS} value={custom.to} min={custom.from} aria-label={t('va.filter.to')} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, to: e.target.value }))} />
            </>
          )}
          {isWeek && <button type="button" className={chipCls(false)} aria-label={t('va.prod.prevWeek')} onClick={() => setDate(addDaysKey(date, -7))}><ChevronLeft size={14} /></button>}
          {!isCustom && (
            <input type="date" className={DATE_CLS} value={date} aria-label={t('va.prod.date')} onChange={(e) => e.target.value && setDate(e.target.value)} />
          )}
          {isWeek && (
            <>
              <button type="button" className={chipCls(false)} aria-label={t('va.prod.nextWeek')} onClick={() => setDate(addDaysKey(date, 7))}><ChevronRight size={14} /></button>
              <select className="rounded-lg border border-warm-200 bg-white py-1.5 pl-2.5 pr-7 text-xs" value={metric} onChange={(e) => setMetric(e.target.value)} aria-label={t('va.prod.metric')}>
                {METRICS.map((m) => <option key={m} value={m}>{t(`va.prod.metric.${m}`)}</option>)}
              </select>
            </>
          )}
        </div>

        <div className="space-y-4 p-4">
          {summaryQuery.isLoading ? <LoadingSpinner /> : !summary ? (
            <p role="alert" className="text-sm text-danger-600">{apiErrorText(summaryQuery.error, t)}</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <KpiCard index={0} icon={CheckCircle} label={t('va.prod.kpi.orders')} value={show(stats?.ordenes ?? 0)} gradient="from-primary-500 to-primary-700" iconBg="bg-primary-100" />
                <KpiCard index={1} icon={Tags} label={t('va.summary.etiquetas')} value={show(stats?.etiquetas ?? 0)} gradient="from-success-500 to-success-700" iconBg="bg-success-100" />
                <KpiCard index={2} icon={Users} label={t('va.summary.personas')} value={stats?.personas ?? 0} gradient="from-accent-400 to-accent-600" iconBg="bg-accent-100" />
                <KpiCard index={3} icon={Activity} label={t('va.prod.kpi.productivity')} value={show(stats?.productividad)} gradient="from-warning-400 to-warning-600" iconBg="bg-warning-100" />
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="card p-5">
                  <CardTitle icon={TrendingUp} aside={(
                    <select className="rounded-lg border border-warm-200 bg-warm-50 py-1 pl-2 pr-7 text-xs font-normal" value={trend} onChange={(e) => setTrend(e.target.value)} aria-label={t('va.prod.metric')}>
                      {TREND_METRICS.map((m) => <option key={m} value={m}>{t(`va.summary.${m}`)}</option>)}
                    </select>
                  )}>{t('va.prod.trend')}</CardTitle>
                  <CreditChart data={chart} name={t(`va.summary.${trend}`)} empty={t('va.prod.empty')} />
                </div>
                <div className="card p-5">
                  <CardTitle icon={Users} tone="bg-accent-100 text-accent-600" aside={(
                    <label className="flex items-center gap-1.5 rounded-lg border border-warm-200 bg-warm-50 px-2 py-1">
                      <Search size={12} className="text-warm-400" />
                      <input className="w-32 bg-transparent text-xs font-normal outline-none" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('va.prod.search')} aria-label={t('va.prod.search')} />
                    </label>
                  )}>{t('va.prod.ranking')}</CardTitle>
                  <Ranking items={ranking} onSelect={setPerson} empty={t('va.prod.empty')} />
                </div>
              </div>

              <SummaryTable summary={summary} />
              {isWeek && body && <WeekTable view={body} people={people} metric={metric} onSelect={setPerson} />}
            </>
          )}
        </div>
      </div>
      <PersonDetail person={person} from={range.from} to={range.to} onClose={() => setPerson(null)} />
    </div>
  )
}
