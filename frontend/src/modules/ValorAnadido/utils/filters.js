import { normalizeCodeFast } from '../../Shared/Wms/normalizeCode'
import { toDateKey } from '../../../core/utils/dateFormat'
import { matchesTab, VA_TABS } from './etiquetado'

export const UNASSIGNED = '__unassigned__'
export const emptyFilters = { tab: 'pendientes', search: '', operators: [], dateFrom: '', dateTo: '', dateBy: '', surtido: '', despacho: '' }

const compact = (v) => normalizeCodeFast(v || '').replace(/[^A-Z0-9]/g, '').toLowerCase()
export const rowDate = (r) => r.record.outboundTime || r.record.expectedTime || r.record.orderCreateTime || ''

/** Fechas por las que puede cortar el rango. */
export const DATE_BASES = ['delivery', 'assigned', 'completed']

/** Fecha que usa una pestana: la elegida a mano o, si no, Completadas corta por termino y el resto por entrega. */
export const dateBasisFor = (f, tab = f.tab) => (tab === f.tab && f.dateBy) || (tab === 'completadas' ? 'completed' : 'delivery')

const basisDate = (r, basis) => {
  if (basis === 'completed') return r.completedAt
  if (basis === 'assigned') return r.assignedAt
  return rowDate(r)
}

/** Filtros que no son la pestana. Buscar por orden ignora el rango de fechas, como en Surtido. */
export function applyFilters(rows, f) {
  const q = (f.search || '').trim().toLowerCase()
  const qc = compact(f.search)
  return rows.filter((r) => {
    if (f.operators.length > 0) {
      const names = r.members.map((m) => m.nombre)
      const hit = f.operators.some((o) => (o === UNASSIGNED ? names.length === 0 : names.includes(o)))
      if (!hit) return false
    }
    if (f.surtido === 'done' && !r.surtidoDone) return false
    if (f.surtido === 'pending' && r.surtidoDone) return false
    if (f.despacho === 'none' && r.dispatch) return false
    if (f.despacho === 'en_folio' && r.dispatch !== 'en_folio') return false
    if (f.despacho === 'despachada' && r.dispatch !== 'despachada') return false
    if (q) {
      const rec = r.record
      const hay = [rec.outboundOrderNo, rec.customerCode, rec.thirdOrderNo, rec.receiverName, rec.logisticsChannel, r.operatorLabel, r.teamNombre].join(' ').toLowerCase()
      const hayCompact = [rec.outboundOrderNo, rec.thirdOrderNo].map(compact).join(' ')
      return hay.includes(q) || (qc && hayCompact.includes(qc))
    }
    if (f.dateFrom || f.dateTo) {
      const d = toDateKey(basisDate(r, f.dateBy))
      if (!d || d === '—') return false
      if (f.dateFrom && d < f.dateFrom) return false
      if (f.dateTo && d > f.dateTo) return false
    }
    return true
  })
}

/** Filas visibles y contadores: cada contador usa la fecha con la que abre su pestana. */
export function visibleRows(rows, f) {
  const byBasis = {}
  const rowsOf = (tab) => {
    const dateBy = dateBasisFor(f, tab)
    byBasis[dateBy] ??= applyFilters(rows, { ...f, dateBy })
    return byBasis[dateBy].filter((r) => matchesTab(r, tab))
  }
  return { counts: Object.fromEntries(VA_TABS.map((tab) => [tab, rowsOf(tab).length])), rows: rowsOf(f.tab) }
}
