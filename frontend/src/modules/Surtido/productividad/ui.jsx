import { Download } from 'lucide-react'
import { SEMAFORO_COLOR } from './utils'

export const TH = 'table-header !px-3 !py-2 !text-[11px]'
export const TD = 'table-cell !px-3 !py-1.5 !text-xs'
export const INPUT = 'input-field w-full !py-1 text-xs'
export const chipCls = (on) => `rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-200 ${
  on ? 'bg-primary-600 text-white shadow-glow' : 'bg-warm-100 text-warm-600 hover:bg-warm-200 hover:text-warm-700'}`

export function SemaforoDot({ value, label }) {
  return (
    <span className="inline-flex items-center gap-1.5" title={label}>
      <span className="h-3 w-3 rounded-full" style={{ background: SEMAFORO_COLOR[value] ?? '#d6d3d1' }} />
      <span className="text-[11px] text-warm-500">{label}</span>
    </span>
  )
}

export function CumplePill({ value, yes, no }) {
  if (value === null || value === undefined) return <span className="text-warm-300">—</span>
  return (
    <span className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${value ? 'bg-success-100 text-success-700' : 'bg-danger-100 text-danger-700'}`}>
      {value ? yes : no}
    </span>
  )
}

/** "Nombre · 18/12 14:05" de quien registro o edito por ultima vez; vacio si no hay dato. */
export function editedLabel(by, at) {
  if (!by && !at) return ''
  const d = at ? new Date(at) : null
  const when = d && !Number.isNaN(d.getTime()) ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ''
  return [by, when].filter(Boolean).join(' · ')
}

export const dmy = (key) => (key ? `${key.slice(8)}/${key.slice(5, 7)}/${key.slice(0, 4)}` : '')
export const num = (v, d = 0) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('es-MX', { maximumFractionDigits: d }))

export function EmptyRow({ cols, text }) {
  return <tr><td colSpan={cols} className="py-10 text-center text-xs text-warm-300">{text}</td></tr>
}

export function Field({ label, children, hint }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-semibold text-warm-600">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-[10px] text-warm-400">{hint}</span>}
    </label>
  )
}

/** Boton discreto para exportar solo la tabla que lo contiene. */
export function ExportTableButton({ label, disabled, onExport }) {
  return (
    <button type="button" disabled={disabled} onClick={onExport} title={label} aria-label={label}
      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-warm-400 transition-colors hover:bg-warm-100 hover:text-warm-700 disabled:cursor-not-allowed disabled:opacity-40">
      <Download size={12} /> {label}
    </button>
  )
}
