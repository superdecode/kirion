import { useMemo } from 'react'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine, Cell, PieChart, Pie, Legend } from 'recharts'
import { Boxes, ClipboardList, Gauge, ShieldCheck } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { KpiCard, CardTitle } from '../../ValorAnadido/components/ProductivityWidgets'
import { aggregateByPerson, dailySeries, semaforoCounts, shortDay, SEMAFORO_COLOR } from './utils'
import { num } from './ui'

const AXIS = { fontSize: 11, fill: '#78716c' }
const TIP = { fontSize: 12, borderRadius: 12, border: '1px solid #e7e5e4' }

function Empty({ text }) {
  return <div className="flex h-60 items-center justify-center text-sm text-warm-400">{text}</div>
}

/** Resumen visual: indicadores y graficas de surtidores y validadores en el rango elegido. */
export default function ResumenPanel({ pickers, validators }) {
  const { t } = useI18nStore()
  const pRows = pickers?.rows ?? []
  const vRows = validators?.rows ?? []
  const metaPs = pickers?.meta_ps ?? 100
  const metaVal = validators?.settings?.val_meta_cajas ?? 0

  const pPeople = useMemo(() => aggregateByPerson(pRows, 'picker').sort((a, b) => b.psPromedio - a.psPromedio), [pRows])
  const vPeople = useMemo(() => aggregateByPerson(vRows, 'nombre').sort((a, b) => b.cajas - a.cajas), [vRows])
  const series = useMemo(() => dailySeries({ s: pRows, v: vRows }).map((d) => ({ ...d, etiqueta: shortDay(d.fecha) })), [pRows, vRows])
  const sem = semaforoCounts(pRows)
  const semData = Object.entries(sem).filter(([, n]) => n > 0).map(([k, n]) => ({ key: k, name: t(`sprod.sem.${k}`), value: n }))

  const totals = {
    sObc: pickers?.totals?.obc ?? 0, sCajas: pickers?.totals?.cajas ?? 0,
    vObc: validators?.totals?.obc ?? 0, vCajas: validators?.totals?.cajas ?? 0,
  }
  const greenPct = pRows.length > 0 ? Math.round((sem.verde / pRows.length) * 100) : 0

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard index={0} icon={ClipboardList} label={t('sprod.kpi.obcSurtidas')} value={num(totals.sObc)} gradient="from-primary-500 to-primary-300" iconBg="bg-primary-50" />
        <KpiCard index={1} icon={Boxes} label={t('sprod.kpi.cajasSurtidas')} value={num(totals.sCajas)} gradient="from-primary-500 to-primary-300" iconBg="bg-primary-50" />
        <KpiCard index={2} icon={ShieldCheck} label={t('sprod.kpi.cajasValidadas')} value={num(totals.vCajas)} gradient="from-success-500 to-success-300" iconBg="bg-success-50" />
        <KpiCard index={3} icon={Gauge} label={t('sprod.kpi.diasVerde')} value={`${greenPct}%`} gradient="from-warning-500 to-warning-300" iconBg="bg-warning-50" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <CardTitle icon={Gauge}>{t('sprod.chart.psPromedio')}</CardTitle>
          {pPeople.length === 0 ? <Empty text={t('sprod.empty.surtidores')} /> : (
            <ResponsiveContainer width="100%" height={Math.max(240, pPeople.length * 34)}>
              <BarChart data={pPeople} layout="vertical" margin={{ left: 10, right: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" horizontal={false} />
                <XAxis type="number" tick={AXIS} tickLine={false} />
                <YAxis type="category" dataKey="nombre" width={120} tick={AXIS} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={TIP} formatter={(v) => [num(v, 1), t('sprod.col.ps')]} />
                <ReferenceLine x={metaPs} stroke="#2e57fe" strokeDasharray="4 4" label={{ value: t('sprod.col.meta'), fontSize: 10, fill: '#2e57fe', position: 'top' }} />
                <Bar dataKey="psPromedio" radius={[0, 6, 6, 0]} maxBarSize={22}>
                  {pPeople.map((p) => <Cell key={p.nombre} fill={p.psPromedio >= metaPs ? SEMAFORO_COLOR.verde : p.psPromedio >= (pickers?.piso_ps ?? 79) ? SEMAFORO_COLOR.amarillo : SEMAFORO_COLOR.rojo} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        <div className="card p-5">
          <CardTitle icon={ShieldCheck} tone="bg-success-100 text-success-600">{t('sprod.chart.cajasValidador')}</CardTitle>
          {vPeople.length === 0 ? <Empty text={t('sprod.empty.validadores')} /> : (
            <ResponsiveContainer width="100%" height={Math.max(240, vPeople.length * 34)}>
              <BarChart data={vPeople} layout="vertical" margin={{ left: 10, right: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" horizontal={false} />
                <XAxis type="number" tick={AXIS} tickLine={false} />
                <YAxis type="category" dataKey="nombre" width={120} tick={AXIS} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={TIP} formatter={(v) => [num(v), t('sprod.col.cajasVal')]} />
                <Bar dataKey="cajas" fill="#16a34a" radius={[0, 6, 6, 0]} maxBarSize={22} />
              </BarChart>
            </ResponsiveContainer>
          )}
          {metaVal > 0 && <p className="mt-2 text-[11px] text-warm-400">{t('sprod.valInfo').replace('{meta}', num(metaVal))}</p>}
        </div>

        <div className="card p-5">
          <CardTitle icon={Boxes}>{t('sprod.chart.diario')}</CardTitle>
          {series.length === 0 ? <Empty text={t('sprod.empty.surtidores')} /> : (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={series} margin={{ left: -10 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
                <XAxis dataKey="etiqueta" tick={AXIS} tickLine={false} />
                <YAxis tick={AXIS} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={TIP} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="s_cajas" name={t('sprod.legend.surtidas')} fill="#2e57fe" radius={[6, 6, 0, 0]} maxBarSize={30} />
                <Bar dataKey="v_cajas" name={t('sprod.legend.validadas')} fill="#16a34a" radius={[6, 6, 0, 0]} maxBarSize={30} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        <div className="card p-5">
          <CardTitle icon={Gauge} tone="bg-warning-100 text-warning-600">{t('sprod.chart.semaforo')}</CardTitle>
          {semData.length === 0 ? <Empty text={t('sprod.empty.surtidores')} /> : (
            <ResponsiveContainer width="100%" height={260}>
              <PieChart>
                <Pie data={semData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={90} paddingAngle={2} label={({ name, value }) => `${name}: ${value}`}>
                  {semData.map((d) => <Cell key={d.key} fill={SEMAFORO_COLOR[d.key]} />)}
                </Pie>
                <Tooltip contentStyle={TIP} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </div>
  )
}
