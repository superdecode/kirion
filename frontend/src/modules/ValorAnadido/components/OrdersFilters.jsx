import { CheckCircle2, Clock, Download, Search, UserCheck, ScanLine, X } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { DATE_BASES, UNASSIGNED, dateBasisFor } from '../utils/filters'

const SELECT_CLS = 'h-10 rounded-xl border border-warm-200 bg-warm-50 pl-3 pr-8 text-sm text-warm-700 outline-none focus:border-primary-400 focus:ring-2 focus:ring-primary-100'
const DATE_CLS = 'w-[118px] bg-transparent text-xs text-warm-700 outline-none'

/** Barra de control, con la misma estructura que Surtido > Ordenes. */
export default function OrdersFilters({ filters, onPatch, onClear, operators, can, completeMode, onToggleComplete, onAssign, selectedCount, onExport, partial, total }) {
  const { t } = useI18nStore()
  return (
    <div className="shrink-0 border-b border-warm-100/60 bg-white/80 px-5 py-2.5 backdrop-blur-2xl">
      <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
        <div className="col-span-2 flex min-h-10 flex-wrap items-center gap-1.5 rounded-xl border border-warm-200 bg-warm-50 px-3 py-1 sm:col-span-1 sm:flex-nowrap">
          <Clock size={13} className="shrink-0 text-warm-400" />
          <select className="border-0 bg-transparent py-0 pl-0 pr-6 text-xs font-semibold text-warm-700 outline-none focus:ring-0" value={dateBasisFor(filters)}
            onChange={(e) => onPatch({ dateBy: e.target.value })} aria-label={t('va.filter.dateBy')} title={t('va.filter.dateBy')}>
            {DATE_BASES.map((b) => <option key={b} value={b}>{t(`va.filter.dateBy.${b}`)}</option>)}
          </select>
          <input type="date" className={DATE_CLS} value={filters.dateFrom} onChange={(e) => onPatch({ dateFrom: e.target.value })} aria-label={t('va.filter.from')} />
          <span className="text-xs text-warm-300">→</span>
          <input type="date" className={DATE_CLS} value={filters.dateTo} onChange={(e) => onPatch({ dateTo: e.target.value })} aria-label={t('va.filter.to')} />
        </div>
        <select className={SELECT_CLS} value={filters.operators[0] ?? ''} onChange={(e) => onPatch({ operators: e.target.value ? [e.target.value] : [] })} aria-label={t('va.filter.operator')}>
          <option value="">{t('va.filter.operator')}</option>
          <option value={UNASSIGNED}>{t('va.filter.unassigned')}</option>
          {operators.map((o) => <option key={o.id} value={o.nombre}>{o.nombre}</option>)}
        </select>
        <select className={SELECT_CLS} value={filters.surtido} onChange={(e) => onPatch({ surtido: e.target.value })} aria-label={t('va.filter.surtido')}>
          <option value="">{t('va.filter.surtido')}</option>
          <option value="done">{t('va.filter.surtido.done')}</option>
          <option value="pending">{t('va.filter.surtido.pending')}</option>
        </select>
        <select className={SELECT_CLS} value={filters.despacho} onChange={(e) => onPatch({ despacho: e.target.value })} aria-label={t('va.filter.despacho')}>
          <option value="">{t('va.filter.despacho')}</option>
          <option value="none">{t('va.filter.despacho.none')}</option>
          <option value="en_folio">{t('va.filter.despacho.folio')}</option>
          <option value="despachada">{t('va.filter.despacho.done')}</option>
        </select>
        <div className="col-span-2 flex h-10 min-w-[240px] flex-1 items-center gap-1.5 rounded-xl border border-warm-200 bg-warm-50 px-3 focus-within:border-primary-400 focus-within:ring-2 focus-within:ring-primary-100 sm:col-span-1">
          <Search size={13} className="shrink-0 text-warm-400" />
          <input type="text" autoComplete="off" spellCheck="false" className="min-w-0 flex-1 bg-transparent text-sm text-warm-700 outline-none"
            value={filters.search} onChange={(e) => onPatch({ search: e.target.value })} placeholder={t('va.search.placeholder')} aria-label={t('va.search.placeholder')} />
        </div>
        <button type="button" className="inline-flex h-10 items-center gap-1 px-2 text-xs font-semibold text-primary-600 hover:text-primary-700" onClick={onClear}>
          <X size={12} /> {t('va.filter.clear')}
        </button>
        {can.export && (
          <button type="button" disabled={partial || total === 0} onClick={onExport}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-warm-200 bg-white px-3 text-sm font-semibold text-warm-600 transition-all hover:bg-warm-50 disabled:cursor-not-allowed disabled:opacity-50 sm:ml-auto">
            <Download size={15} /> {partial ? t('va.export.loading') : `${t('va.export')} (${total})`}
          </button>
        )}
        {can.complete && (
          <button type="button" aria-pressed={completeMode} onClick={onToggleComplete}
            className={`inline-flex h-10 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-all ${can.export ? '' : 'sm:ml-auto'} ${
              completeMode ? 'border-success-300 bg-success-100 text-success-800' : 'border-warm-200 bg-white text-warm-600 hover:bg-warm-50'
            }`}>
            {completeMode ? <CheckCircle2 size={15} /> : <ScanLine size={15} />} {t('va.complete.modo')}
          </button>
        )}
        {can.assign && (
          <button type="button" className={`btn-primary inline-flex h-10 items-center justify-center gap-2 text-sm ${can.complete || can.export ? '' : 'sm:ml-auto'}`} onClick={onAssign}>
            <UserCheck size={15} /> {t('va.assign.open')}{selectedCount > 0 ? ` (${selectedCount})` : ''}
          </button>
        )}
      </div>
    </div>
  )
}
