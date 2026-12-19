import { useMemo, useState } from 'react'
import { Pencil, Search } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { TH, TD, SemaforoDot, CumplePill, EmptyRow, ExportTableButton, dmy, num } from './ui'
import { downloadTable, pickerExportRows, sumRows } from './utils'

/** Reporte diario de surtidores (OBC, cajas, PS, meta, cumple, semaforo, ranking, cajas por hora). */
export default function SurtidoresPanel({ report, canEdit, onEdit }) {
  const { t } = useI18nStore()
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const rows = useMemo(() => (report?.rows ?? []).filter((r) => !q || r.picker.toLowerCase().includes(q)), [report, q])
  const totals = report?.totals ?? { obc: 0, cajas: 0, errores: 0, ps: 0 }
  const missing = (report?.rows ?? []).length === 0
  const exportTable = () => downloadTable(pickerExportRows({ rows, totals: q ? sumRows(rows) : totals }, t), t('sprod.tab.surtidores'), `surtidores_${report.from}_${report.to}.xlsx`)
    .catch(() => useToastStore.getState().error(t('toast.error')))

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-warm-100 px-4 py-3">
        <p className="text-xs text-warm-500">{t('sprod.metaInfo')}</p>
        <div className="relative ml-auto w-full sm:w-60">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-warm-300" />
          <input type="search" className="input-field w-full !py-1.5 pl-7 text-xs" placeholder={t('sprod.search')} aria-label={t('sprod.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <ExportTableButton label={t('sprod.exportTable')} disabled={missing || rows.length === 0} onExport={exportTable} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="border-b border-warm-100 bg-warm-50">
            <tr>
              <th className={TH}>{t('sprod.col.fecha')}</th><th className={TH}>{t('sprod.col.colaborador')}</th>
              <th className={`${TH} text-right`}>OBC</th><th className={`${TH} text-right`}>{t('sprod.col.cajas')}</th>
              <th className={`${TH} text-right`}>{t('sprod.col.ps')}</th><th className={`${TH} text-right`}>{t('sprod.col.meta')}</th>
              <th className={TH}>{t('sprod.col.cumple')}</th><th className={TH}>{t('sprod.col.semaforo')}</th>
              <th className={`${TH} text-center`}>{t('sprod.col.ranking')}</th><th className={`${TH} text-right`}>{t('sprod.col.cajasHora')}</th>
              <th className={`${TH} text-right`}>{t('sprod.col.errores')}</th><th className={TH}>{t('sprod.col.asistencia')}</th>{canEdit && <th className={TH} />}
            </tr>
          </thead>
          <tbody className="divide-y divide-warm-50">
            {(missing || rows.length === 0) && <EmptyRow cols={canEdit ? 14 : 13} text={missing ? t('sprod.empty.surtidores') : t('sprod.empty.search')} />}
            {rows.map((r) => (
              <tr key={r.id} className="table-row">
                <td className={`${TD} whitespace-nowrap tabular-nums text-warm-600`}>{dmy(r.fecha)}</td>
                <td className={`${TD} font-semibold text-warm-800`}>{r.picker}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(r.obc)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(r.cajas)}</td>
                <td className={`${TD} text-right font-semibold tabular-nums`}>{num(r.ps, 1)}</td>
                <td className={`${TD} text-right tabular-nums text-warm-400`}>{num(r.meta_ps, 1)}</td>
                <td className={TD}><CumplePill value={r.cumple} yes={t('sprod.si')} no={t('sprod.no')} /></td>
                <td className={TD}><SemaforoDot value={r.semaforo} label={t(`sprod.sem.${r.semaforo}`)} /></td>
                <td className={`${TD} text-center font-bold tabular-nums`}>{r.ranking}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(r.cajas_hora, 1)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(r.errores)}</td>
                <td className={`${TD} text-warm-500`}>{r.asistencia}</td>
                {canEdit && <td className={TD}><button type="button" aria-label={t('sprod.edit')} className="rounded-md p-1 text-warm-300 hover:text-primary-600" onClick={() => onEdit(r.fecha)}><Pencil size={13} /></button></td>}
              </tr>
            ))}
          </tbody>
          {!missing && (
            <tfoot className="border-t-2 border-warm-200 bg-primary-50/50">
              <tr className="font-bold text-warm-800">
                <td className={TD} colSpan={2}>{t('sprod.total')}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(totals.obc)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(totals.cajas)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(totals.ps, 1)}</td>
                <td className={TD} colSpan={canEdit ? 4 : 3} /><td className={`${TD} text-right tabular-nums`}>{num(totals.errores)}</td><td className={TD} colSpan={canEdit ? 2 : 1} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <p className="border-t border-warm-100 px-4 py-2 text-[11px] text-warm-400">{t('sprod.surtNote')}</p>
    </div>
  )
}
