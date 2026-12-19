import { useMemo } from 'react'
import {
  AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine, Cell, PieChart, Pie, Legend,
} from 'recharts'
import { Boxes, ClipboardList, Gauge, ShieldCheck, Trophy, Users, TrendingUp } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { KpiCard, CardTitle, Ranking } from '../../ValorAnadido/components/ProductivityWidgets'
import { aggregateByPerson, dailySeries, semaforoCounts, shortDay, SEMAFORO_COLOR } from './utils'
import { num } from './ui'

const AXIS = { fontSize: 12, fill: '#78716c' }
const TIP = { fontSize: 13, borderRadius: 12, border: '1px solid #e7e5e4', boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }
const BLUE = '#2e57fe'
const GREEN = '#16a34a'

const Empty = ({ text, h = 'h-60' }) => <div className={`flex ${h} items-center justify-center text-sm text-warm-400`}>{text}</div>
const grad = (id, color) => (
  <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stopColor={color} stopOpacity={0.3} />
    <stop offset="95%" stopColor={color} stopOpacity={0} />
  </linearGradient>
)

/** Resumen general: indicadores y graficas de surtidores y validadores, con el estilo del dashboard de DropScan. */
export default function ResumenPanel({ pickers, validators }) {
  const { t } = useI18nStore()
  const pRows = pickers?.rows ?? []
  const vRows = validators?.rows ?? []
  const metaVal = validators?.settings?.val_meta_cajas ?? 0

  const pPeople = useMemo(() => aggregateByPerson(pRows, 'picker').sort((a, b) => b.psPromedio - a.psPromedio), [pRows])
  const vPeople = useMemo(() => aggregateByPerson(vRows, 'nombre').sort((a, b) => b.cajasHora - a.cajasHora), [vRows])
  const series = useMemo(() => dailySeries({ s: pRows, v: vRows }).map((d) => ({ ...d, etiqueta: shortDay(d.fecha) })), [pRows, vRows])
  const sem = semaforoCounts(pRows)
  const withMeta = sem.verde + sem.amarillo + sem.rojo
  const semData = ['verde', 'amarillo', 'rojo'].filter((k) => sem[k] > 0).map((k) => ({ key: k, name: t(`sprod.sem.${k}`), value: sem[k] }))
  const greenPct = withMeta > 0 ? Math.round((sem.verde / withMeta) * 100) : null

  const totals = {
    sObc: pickers?.totals?.obc ?? 0, sCajas: pickers?.totals?.cajas ?? 0,
    vObc: validators?.totals?.obc ?? 0, vCajas: validators?.totals?.cajas ?? 0,
  }
  const colorOf = (p) => (p.diasConMeta === 0 ? '#a8a29e' : p.verdes / p.diasConMeta >= 0.7 ? SEMAFORO_COLOR.verde : p.verdes / p.diasConMeta >= 0.4 ? SEMAFORO_COLOR.amarillo : SEMAFORO_COLOR.rojo)

  const rankP = pPeople.slice(0, 10).map((p) => ({ id: p.nombre, person: p, nombre: p.nombre, value: num(p.psPromedio, 1), unit: t('sprod.col.ps'), detail: `${num(p.obc)} OBC · ${num(p.cajas)} ${t('sprod.col.cajas').toLowerCase()}` }))
  const rankV = vPeople.slice(0, 10).map((p) => ({ id: p.nombre, person: p, nombre: p.nombre, value: num(p.cajasHora, 1), unit: t('sprod.unit.cajasHora'), detail: `${num(p.obc)} OBC · ${num(p.cajas)} ${t('sprod.col.cajas').toLowerCase()}` }))
  const noop = () => {}

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiCard index={0} icon={ClipboardList} label={t('sprod.kpi.obcSurtidas')} value={num(totals.sObc)} gradient="from-primary-500 to-primary-700" iconBg="bg-primary-400/20" />
        <KpiCard index={1} icon={Boxes} label={t('sprod.kpi.cajasSurtidas')} value={num(totals.sCajas)} gradient="from-primary-500 to-primary-700" iconBg="bg-primary-400/20" />
        <KpiCard index={2} icon={ShieldCheck} label={t('sprod.kpi.obcValidadas')} value={num(totals.vObc)} gradient="from-success-500 to-accent-600" iconBg="bg-success-400/20" />
        <KpiCard index={3} icon={Boxes} label={t('sprod.kpi.cajasValidadas')} value={num(totals.vCajas)} gradient="from-success-500 to-accent-600" iconBg="bg-success-400/20" />
        <KpiCard index={4} icon={Gauge} label={t('sprod.kpi.diasVerde')} value={greenPct === null ? '—' : `${greenPct}%`} gradient="from-warning-400 to-warning-600" iconBg="bg-warning-400/20" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <CardTitle icon={TrendingUp}>{t('sprod.chart.diario')}</CardTitle>
          {series.length === 0 ? <Empty text={t('sprod.empty.surtidores')} h="h-72" /> : (
            <ResponsiveContainer width="100%" height={300}>
              <AreaChart data={series}>
                <defs>{grad('gSurt', BLUE)}{grad('gVal', GREEN)}</defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
                <XAxis dataKey="etiqueta" tick={AXIS} />
                <YAxis tick={AXIS} />
                <Tooltip contentStyle={TIP} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area type="monotone" dataKey="s_cajas" name={t('sprod.legend.surtidas')} stroke={BLUE} strokeWidth={3} fill="url(#gSurt)" />
                <Area type="monotone" dataKey="v_cajas" name={t('sprod.legend.validadas')} stroke={GREEN} strokeWidth={3} fill="url(#gVal)" />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>

        <div className="card p-5">
          <CardTitle icon={Gauge} tone="bg-warning-100 text-warning-600">{t('sprod.chart.semaforo')}</CardTitle>
          {semData.length === 0 ? <Empty text={t('sprod.empty.sinMeta')} h="h-72" /> : (
            <div className="flex items-center gap-4">
              <ResponsiveContainer width="50%" height={260}>
                <PieChart>
                  <Pie data={semData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={95} innerRadius={55} paddingAngle={2} strokeWidth={0}>
                    {semData.map((d) => <Cell key={d.key} fill={SEMAFORO_COLOR[d.key]} />)}
                  </Pie>
                  <Tooltip contentStyle={TIP} />
                </PieChart>
              </ResponsiveContainer>
              <div className="flex-1 space-y-2">
                {semData.map((d) => (
                  <div key={d.key} className="flex items-center gap-2">
                    <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: SEMAFORO_COLOR[d.key] }} />
                    <span className="flex-1 text-xs text-warm-600">{d.name}</span>
                    <span className="rounded-md bg-warm-50 px-2 py-0.5 text-xs font-bold text-warm-700">{d.value}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <CardTitle icon={Trophy} tone="bg-primary-100 text-primary-600">{t('sprod.chart.rankSurtidores')}</CardTitle>
          <Ranking items={rankP} onSelect={noop} empty={t('sprod.empty.surtidores')} />
        </div>
        <div className="card p-5">
          <CardTitle icon={Trophy} tone="bg-success-100 text-success-600">{t('sprod.chart.rankValidadores')}</CardTitle>
          <Ranking items={rankV} onSelect={noop} empty={t('sprod.empty.validadores')} />
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <CardTitle icon={Users}>{t('sprod.chart.psPromedio')}</CardTitle>
          {pPeople.length === 0 ? <Empty text={t('sprod.empty.surtidores')} /> : (
            <ResponsiveContainer width="100%" height={Math.max(260, pPeople.length * 32)}>
              <BarChart data={pPeople} layout="vertical" margin={{ left: 10, right: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" horizontal={false} />
                <XAxis type="number" tick={AXIS} />
                <YAxis type="category" dataKey="nombre" width={130} tick={AXIS} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={TIP} formatter={(v) => [num(v, 1), t('sprod.col.ps')]} />
                <Bar dataKey="psPromedio" radius={[0, 6, 6, 0]} maxBarSize={22}>
                  {pPeople.map((p) => <Cell key={p.nombre} fill={colorOf(p)} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
          <p className="mt-2 text-[11px] text-warm-400">{t('sprod.chart.colorNote')}</p>
        </div>

        <div className="card p-5">
          <CardTitle icon={ShieldCheck} tone="bg-success-100 text-success-600">{t('sprod.chart.cajasValidador')}</CardTitle>
          {vPeople.length === 0 ? <Empty text={t('sprod.empty.validadores')} /> : (
            <ResponsiveContainer width="100%" height={Math.max(260, vPeople.length * 32)}>
              <BarChart data={[...vPeople].sort((a, b) => b.cajas - a.cajas)} layout="vertical" margin={{ left: 10, right: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" horizontal={false} />
                <XAxis type="number" tick={AXIS} />
                <YAxis type="category" dataKey="nombre" width={130} tick={AXIS} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={TIP} formatter={(v) => [num(v), t('sprod.col.cajasVal')]} />
                {metaVal > 0 && validators?.rows?.length > 0 && new Set(vRows.map((r) => r.fecha)).size === 1 && (
                  <ReferenceLine x={metaVal} stroke={BLUE} strokeDasharray="4 4" label={{ value: t('sprod.col.meta'), fontSize: 10, fill: BLUE, position: 'top' }} />
                )}
                <Bar dataKey="cajas" fill={GREEN} radius={[0, 6, 6, 0]} maxBarSize={22} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </div>
  )
}
