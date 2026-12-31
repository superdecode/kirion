import { memo } from 'react'
import { AlertTriangle, Eye, Users, User, UserCheck, Download, RefreshCw, X } from 'lucide-react'
import StatusPill from '../../../core/components/common/StatusPill'
import TablePagination from '../../../core/components/common/TablePagination'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { fmtDate, fmtDateTime, fmtTimeShort } from '../../../core/utils/dateFormat'
import { isWaitingSurtido, partialText, partialDetail } from '../utils/etiquetado'

const STATE_CLS = {
  pending: 'bg-warm-100 text-warm-600',
  assigned: 'bg-primary-100 text-primary-700',
  completed: 'bg-success-100 text-success-700',
  no_aplica: 'bg-warm-50 text-warm-400',
}
const DISPATCH_CLS = { despachada: 'bg-success-100 text-success-700', en_folio: 'bg-accent-100 text-accent-700' }
const ICON_BTN = 'rounded-lg border border-transparent p-1.5 text-warm-400 transition-all hover:border-primary-200 hover:bg-primary-50 hover:text-primary-600'
const TH = 'table-header whitespace-nowrap'

function DateCell({ value }) {
  if (!value) return <span className="text-warm-300">—</span>
  return (
    <div className="leading-none" title={fmtDateTime(value)}>
      <span className="block text-xs text-warm-700">{fmtDate(value)}</span>
      <span className="mt-1 block text-[10px] text-warm-400">{fmtTimeShort(value)}</span>
    </div>
  )
}

const WORK_CLS = 'rounded-md border border-warm-200 bg-warm-50 px-1.5 py-0.5 text-[10px] font-semibold text-warm-600'

const Row = memo(function Row({ row, checked, onToggle, onOpen, t }) {
  const rec = row.record
  const waiting = isWaitingSurtido(row)
  return (
    <tr onClick={() => onOpen(row.obc)} className={`cursor-pointer transition-colors hover:bg-primary-100 ${checked ? 'bg-primary-50/40' : ''}`}>
      <td className="table-cell w-8" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" className="cb" checked={checked} onChange={() => onToggle(row.obc)} aria-label={row.obc} />
      </td>
      <td className="table-cell col-code">
        <span className="font-mono text-xs font-semibold text-primary-700">{row.obc}</span>
      </td>
      <td className="table-cell col-date"><DateCell value={rec.outboundTime || rec.expectedTime} /></td>
      <td className="table-cell col-name hidden lg:[display:table-cell]"><span className="block truncate text-xs text-warm-700">{rec.receiverName || '—'}</span></td>
      <td className="table-cell text-center text-xs font-semibold tabular-nums text-warm-700">{row.cajas ?? <span className="text-warm-300">—</span>}</td>
      <td className="table-cell">
        <span className="flex gap-1">
          {row.requiere && row.plan.cajas.on && <span className={WORK_CLS}>{t('va.work.boxes')}</span>}
          {row.requiere && row.plan.sku.on && <span className={WORK_CLS}>{t('va.work.sku')}</span>}
          {!row.requiere && <span className="text-xs text-warm-300">—</span>}
        </span>
      </td>
      <td className="table-cell col-name">
        {row.members.length > 0 ? (
          <span className="flex items-center gap-1 text-xs text-warm-700" title={row.teamNombre ?? undefined}>
            {row.members.length > 1 ? <Users size={10} className="shrink-0 text-warm-300" /> : <User size={10} className="shrink-0 text-warm-300" />}
            {row.operatorLabel}
          </span>
        ) : <span className="text-xs text-warm-300">{row.requiere && !row.hasRecord ? t('va.noRecord') : '—'}</span>}
      </td>
      <td className="table-cell col-status">
        {row.cancelled ? <StatusPill className="bg-danger-100 text-danger-700">{t('va.surtido.cancelled')}</StatusPill>
          : waiting ? <StatusPill className="whitespace-nowrap bg-warning-100 text-warning-700">{t('va.surtido.waiting')}</StatusPill>
          : <StatusPill className="bg-success-100 text-success-700">{t('va.surtido.done')}</StatusPill>}
      </td>
      <td className="table-cell col-status">
        <span className="inline-flex items-center gap-1.5">
          {row.anomaly && row.vaState !== 'completed'
            ? <span title={row.anomaly.nota}><StatusPill className="bg-danger-100 text-danger-700">{t('va.state.anomaly')}</StatusPill></span>
            : row.descuento
              ? <span title={partialText(t, row.descuento)}><StatusPill className="bg-warning-100 text-warning-700">{t('va.partial')}</StatusPill></span>
              : <StatusPill className={STATE_CLS[row.vaState]}>{t(`va.state.${row.vaState}`)}</StatusPill>}
          {row.anomaly && row.vaState === 'completed' && (
            <span role="img" title={`${t('va.state.anomaly')}: ${row.anomaly.nota}`} aria-label={t('va.state.anomaly')}><AlertTriangle size={14} className="text-danger-500" /></span>
          )}
        </span>
        {row.descuento && <span className="mt-1 block whitespace-nowrap text-[10px] tabular-nums text-warm-500">{partialDetail(t, row.descuento)}</span>}
      </td>
      <td className="table-cell col-date hidden xl:[display:table-cell]"><DateCell value={row.assignedAt} /></td>
      <td className="table-cell col-date hidden xl:[display:table-cell]"><DateCell value={row.completedAt} /></td>
      <td className="table-cell col-status hidden lg:[display:table-cell]">
        {row.dispatch ? <StatusPill className={DISPATCH_CLS[row.dispatch]}>{t(`va.despacho.${row.dispatch}`)}</StatusPill> : <span className="text-xs text-warm-300">{t('va.despacho.none')}</span>}
      </td>
      <td className="table-cell col-actions text-right" onClick={(e) => e.stopPropagation()}>
        <button type="button" className={ICON_BTN} title={t('va.detail.open')} aria-label={`${t('va.detail.open')} ${row.obc}`} onClick={() => onOpen(row.obc)}><Eye size={14} /></button>
      </td>
    </tr>
  )
})

// `[display:table-cell]` en vez de `lg:table-cell`: esa variante tambien arrastra los estilos de la clase .table-cell.
const COLS = [
  ['va.col.order', 'col-code'], ['va.col.delivery', 'col-date'], ['va.col.destino', 'col-name hidden lg:[display:table-cell]'],
  ['va.col.boxes', 'text-center'], ['va.col.work', 'col-status'],
  ['va.col.operator', 'col-name'], ['va.col.surtido', 'col-status'], ['va.col.etiquetado', 'col-status'],
  ['va.col.assigned', 'col-date hidden xl:[display:table-cell]'], ['va.col.completed', 'col-date hidden xl:[display:table-cell]'],
  ['va.col.despacho', 'col-status hidden lg:[display:table-cell]'], ['va.col.actions', 'col-actions text-right'],
]

/** Tabla con la barra de acciones por seleccion y la paginacion dentro de la tarjeta, como Surtido. */
export default function OrdersTable({ rows, total, page, pageSize, onPageChange, onPageSizeChange, selected, onToggle, onToggleAll, onSelectFiltered, onClearSelected, onAssign, onStatus, onExportSelected, can, onOpen }) {
  const { t } = useI18nStore()
  const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.obc))
  const someChecked = selected.size > 0
  return (
    <div className="card table-shell overflow-hidden">
      {someChecked && (
        <div className="flex flex-wrap items-center gap-3 border-b border-primary-100 bg-primary-50 px-4 py-2.5">
          <span className="text-xs font-semibold tabular-nums text-primary-700">{t('va.assign.selected').replace('{n}', selected.size)}</span>
          {allChecked && selected.size < total && <button type="button" className="text-xs font-semibold text-primary-700 underline hover:text-primary-800" onClick={onSelectFiltered}>{t('va.selectFiltered').replace('{n}', total)}</button>}
          {can.assign && <button type="button" className="inline-flex items-center gap-1.5 rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-700" onClick={onAssign}><UserCheck size={12} /> {t('va.assign.open')}</button>}
          {(can.complete || can.resolve || can.reassign || can.reopen) && <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-primary-200 bg-white px-3 py-1.5 text-xs font-semibold text-primary-700 hover:bg-primary-100" onClick={onStatus}><RefreshCw size={12} /> {t('va.bulk.status')}</button>}
          {can.export && <button type="button" className="inline-flex items-center gap-1.5 rounded-lg bg-success-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-success-700" onClick={onExportSelected}><Download size={12} /> {t('va.export')}</button>}
          <button type="button" className="ml-auto inline-flex items-center gap-1 text-xs text-warm-500 hover:text-warm-700" onClick={onClearSelected}><X size={12} /> {t('common.clear')}</button>
        </div>
      )}
      <div className="table-scroll overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-[5] border-b border-warm-100 bg-warm-50">
            <tr>
              <th className={`${TH} w-8`}>
                <input type="checkbox" className="cb" checked={allChecked} ref={(el) => { if (el) el.indeterminate = someChecked && !allChecked }}
                  onChange={() => onToggleAll(rows, allChecked)} aria-label={t('va.assign.select')} />
              </th>
              {COLS.map(([key, cls]) => <th key={key} className={`${TH} ${cls}`}>{t(key)}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-warm-50">
            {rows.length === 0 && <tr><td colSpan={COLS.length + 1} className="px-4 py-16 text-center text-sm text-warm-400">{t('va.empty')}</td></tr>}
            {rows.map((row) => (
              <Row key={row.obc} row={row} checked={selected.has(row.obc)} onToggle={onToggle} onOpen={onOpen} t={t} />
            ))}
          </tbody>
        </table>
      </div>
      <TablePagination page={page} pageSize={pageSize} totalItems={total} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />
    </div>
  )
}
