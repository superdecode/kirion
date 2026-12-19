import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { TH, TD, CumplePill, EmptyRow, ExportTableButton, dmy, num } from './ui'
import { downloadTable, validatorExportRows, sumRows } from './utils'

/** Indicador diario de validadores, calculado con lo que ya registra el sistema al validar. */
export default function ValidadoresPanel({ report }) {
  const { t } = useI18nStore()
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const rows = useMemo(() => (report?.rows ?? []).filter((r) => !q || r.nombre.toLowerCase().includes(q)), [report, q])
  const totals = report?.totals ?? { obc: 0, cajas: 0, errores: 0 }
  const meta = report?.settings?.val_meta_cajas
  const missing = (report?.rows ?? []).length === 0
  const exportTable = () => downloadTable(validatorExportRows({ rows, totals: q ? sumRows(rows) : totals }, meta ?? '', t), t('sprod.tab.validadores'), `validadores_${report.from}_${report.to}.xlsx`)
    .catch(() => useToastStore.getState().error(t('toast.error')))

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-warm-100 px-4 py-3">
        <p className="text-xs text-warm-500">{t('sprod.valInfo').replace('{meta}', meta ? num(meta) : '—')}</p>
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
              <th className={`${TH} text-right`}>{t('sprod.col.obcVal')}</th><th className={`${TH} text-right`}>{t('sprod.col.cajasVal')}</th>
              <th className={`${TH} text-right`}>{t('sprod.col.rechazos')}</th><th className={`${TH} text-right`}>{t('sprod.col.horasActivas')}</th>
              <th className={TH}>{t('sprod.col.cumple')}</th><th className={`${TH} text-right`}>{t('sprod.col.productividad')}</th>
              <th className={`${TH} text-center`}>{t('sprod.col.ranking')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-warm-50">
            {(missing || rows.length === 0) && <EmptyRow cols={9} text={missing ? t('sprod.empty.validadores') : t('sprod.empty.search')} />}
            {rows.map((r) => (
              <tr key={`${r.fecha}-${r.operator_id}`} className="table-row">
                <td className={`${TD} whitespace-nowrap tabular-nums text-warm-600`}>{dmy(r.fecha)}</td>
                <td className={`${TD} font-semibold text-warm-800`}>{r.nombre}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(r.obc)}</td>
                <td className={`${TD} text-right font-semibold tabular-nums`}>{num(r.cajas)}</td>
                <td className={`${TD} text-right tabular-nums text-warm-500`}>{num(r.errores)}</td>
                <td className={`${TD} text-right tabular-nums text-warm-500`}>{num(r.horas_activas, 1)}</td>
                <td className={TD}><CumplePill value={r.cumple} yes={t('sprod.si')} no={t('sprod.no')} /></td>
                <td className={`${TD} text-right tabular-nums`}>{num(r.productividad, 1)}</td>
                <td className={`${TD} text-center font-bold tabular-nums`}>{r.ranking}</td>
              </tr>
            ))}
          </tbody>
          {!missing && (
            <tfoot className="border-t-2 border-warm-200 bg-warning-50/60">
              <tr className="font-bold text-warm-800">
                <td className={TD} colSpan={2}>{t('sprod.total')}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(totals.obc)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(totals.cajas)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(totals.errores)}</td><td colSpan={4} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <p className="border-t border-warm-100 px-4 py-2 text-[11px] text-warm-400">{t('sprod.valNote')}</p>
    </div>
  )
}
