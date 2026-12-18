import { AlertTriangle } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { formatCredit, shortDay, SUMMARY_COLUMNS } from '../utils/productivity'

const STRONG = new Set(['etiquetas', 'productividad'])

/** Resumen por dia, del mas reciente al mas antiguo. */
export default function SummaryTable({ summary }) {
  const { t } = useI18nStore()
  const cell = (day, key) => (day[key] === null ? <span className="text-warm-300">—</span> : formatCredit(day[key]))
  const cls = (key) => `table-cell text-center tabular-nums ${STRONG.has(key) ? 'font-bold text-warm-800' : 'text-warm-600'}`
  return (
    <div className="card table-shell overflow-hidden">
      <h3 className="border-b border-warm-100 px-4 py-3 text-sm font-bold text-warm-700">{t('va.summary.title')}</h3>
      <div className="table-scroll overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="border-b border-warm-100 bg-warm-50">
            <tr>
              <th className="table-header">{t('va.prod.date')}</th>
              {SUMMARY_COLUMNS.map((c) => <th key={c} className="table-header whitespace-nowrap text-center">{t(`va.summary.${c}`)}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-warm-50">
            {[...summary.days].reverse().map((d) => (
              <tr key={d.date} className="hover:bg-primary-50/40">
                <td className="table-cell font-semibold text-warm-800">{shortDay(d.date)}</td>
                {SUMMARY_COLUMNS.map((c) => (
                  <td key={c} className={cls(c)}>
                    {cell(d, c)}
                    {c === 'etiquetasSku' && d.skuSinCantidad > 0 && (
                      <span className="ml-1 inline-flex align-middle text-warning-600" title={t('va.summary.missing').replace('{n}', d.skuSinCantidad)}><AlertTriangle size={11} /></span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-warm-200 bg-warm-50 font-bold">
              <td className="table-cell">{t('va.prod.total')}</td>
              {SUMMARY_COLUMNS.map((c) => <td key={c} className="table-cell text-center tabular-nums">{cell(summary.total, c)}</td>)}
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="border-t border-warm-100 px-4 py-2 text-[11px] text-warm-400">
        {t('va.summary.note')}{summary.total.skuSinCantidad > 0 ? ` ${t('va.summary.missing').replace('{n}', summary.total.skuSinCantidad)}` : ''}
      </p>
    </div>
  )
}
