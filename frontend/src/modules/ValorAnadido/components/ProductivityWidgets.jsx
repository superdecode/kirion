import { motion } from 'framer-motion'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'

/** Tarjeta de indicador, con el mismo lenguaje visual que el dashboard de DropScan. */
export function KpiCard({ icon: Icon, label, value, gradient, iconBg, index = 0 }) {
  return (
    <motion.div className="card relative overflow-hidden p-5"
      initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.07, duration: 0.4, ease: [0.16, 1, 0.3, 1] }}>
      <div className={`absolute -right-4 -top-4 h-20 w-20 rounded-full bg-gradient-to-br ${gradient} opacity-[0.07]`} />
      <div className={`mb-3 flex h-10 w-10 items-center justify-center rounded-xl ${iconBg}`}><Icon className="h-5 w-5 text-warm-600" /></div>
      <p className="text-2xl font-extrabold tracking-tight text-warm-800">{value}</p>
      <p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-warm-400">{label}</p>
    </motion.div>
  )
}

export function CardTitle({ icon: Icon, tone = 'bg-primary-100 text-primary-600', children, aside }) {
  return (
    <h3 className="mb-4 flex items-center gap-2 text-sm font-bold text-warm-700">
      <span className={`flex h-6 w-6 items-center justify-center rounded-lg ${tone}`}><Icon className="h-3 w-3" /></span>
      {children}
      {aside && <span className="ml-auto">{aside}</span>}
    </h3>
  )
}

export function CreditChart({ data, name, empty }) {
  if (data.every((d) => !d.valor)) return <div className="flex h-72 items-center justify-center text-sm text-warm-400">{empty}</div>
  return (
    <ResponsiveContainer width="100%" height={288}>
      <BarChart data={data} margin={{ left: -18 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
        <XAxis dataKey="etiqueta" tick={{ fontSize: 11, fill: '#78716c' }} tickLine={false} />
        <YAxis tick={{ fontSize: 11, fill: '#78716c' }} tickLine={false} axisLine={false} />
        <Tooltip cursor={{ fill: '#f0f4ff' }} contentStyle={{ fontSize: 12, borderRadius: 12, border: '1px solid #e7e5e4' }} />
        <Bar dataKey="valor" name={name} fill="#2e57fe" radius={[6, 6, 0, 0]} maxBarSize={44} />
      </BarChart>
    </ResponsiveContainer>
  )
}

const RANK_CLS = [
  'bg-gradient-to-br from-yellow-300 to-yellow-500 text-yellow-900 shadow-sm',
  'bg-gradient-to-br from-warm-200 to-warm-300 text-warm-700',
  'bg-gradient-to-br from-orange-200 to-orange-300 text-orange-800',
]

export function Ranking({ items, onSelect, empty }) {
  if (items.length === 0) return <p className="py-8 text-center text-sm text-warm-400">{empty}</p>
  return (
    <ul className="max-h-72 space-y-1 overflow-y-auto">
      {items.map((item, i) => (
        <li key={item.id}>
          <button type="button" onClick={() => onSelect(item.person)} className="flex w-full items-center gap-3 rounded-xl p-2.5 text-left transition-colors hover:bg-warm-50">
            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[11px] font-bold ${RANK_CLS[i] ?? 'bg-warm-100 text-warm-500'}`}>{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-warm-700">{item.nombre}</span>
              <span className="block truncate text-[10px] font-medium text-warm-400">{item.detail}</span>
            </span>
            <span className="text-sm font-bold text-primary-600">{item.value} <span className="text-xs font-normal text-warm-400">{item.unit}</span></span>
          </button>
        </li>
      ))}
    </ul>
  )
}
