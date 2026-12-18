import { normalizeCodeFast } from '../../Shared/Wms/normalizeCode'
import { toDateKey } from '../../../core/utils/dateFormat'
import { matchesTab, countTabs } from './etiquetado'

export const UNASSIGNED = '__unassigned__'
export const emptyFilters = { tab: 'pendientes', search: '', operators: [], dateFrom: '', dateTo: '', surtido: '', despacho: '' }

const compact = (v) => normalizeCodeFast(v || '').replace(/[^A-Z0-9]/g, '').toLowerCase()
export const rowDate = (r) => r.record.outboundTime || r.record.expectedTime || r.record.orderCreateTime || ''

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
      const d = toDateKey(rowDate(r))
      if (!d || d === '—') return false
      if (f.dateFrom && d < f.dateFrom) return false
      if (f.dateTo && d > f.dateTo) return false
    }
    return true
  })
}

/** Filas visibles y contadores de pestanas (los contadores respetan los demas filtros). */
export function visibleRows(rows, f) {
  const base = applyFilters(rows, f)
  return { counts: countTabs(base), rows: base.filter((r) => matchesTab(r, f.tab)) }
}
