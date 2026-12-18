import { useI18nStore } from '../../../core/stores/i18nStore'
import { formatCredit } from '../utils/productivity'

/** Semana de lunes a domingo: fila por persona, columna por dia y totales. */
export default function WeekTable({ view, people, metric, onSelect }) {
  const { t } = useI18nStore()
  const cell = (v) => formatCredit(v) ?? <span className="text-warm-300">{t('va.prod.noData')}</span>
  return (
    <div className="card table-shell overflow-hidden">
      <div className="table-scroll overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="border-b border-warm-100 bg-warm-50">
            <tr>
              <th className="table-header">{t('va.prod.person')}</th>
              {view.days.map((d) => <th key={d} className="table-header text-center">{d.slice(8)}/{d.slice(5, 7)}</th>)}
              <th className="table-header text-center">{t('va.prod.total')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-warm-50">
            {people.length === 0 && <tr><td colSpan={view.days.length + 2} className="px-4 py-10 text-center text-sm text-warm-400">{t('va.prod.empty')}</td></tr>}
            {people.map((p) => (
              <tr key={p.operador_id} className="cursor-pointer transition-colors hover:bg-primary-100" onClick={() => onSelect(p)}>
                <td className="table-cell font-semibold text-warm-800">{p.nombre}</td>
                {view.days.map((d) => <td key={d} className="table-cell text-center tabular-nums">{p.days[d] ? cell(p.days[d][metric]) : <span className="text-warm-300">·</span>}</td>)}
                <td className="table-cell text-center font-bold tabular-nums">{cell(p.total[metric])}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-warm-200 bg-warm-50 font-bold">
              <td className="table-cell">{t('va.prod.total')}</td>
              {view.days.map((d) => <td key={d} className="table-cell text-center tabular-nums">{cell(view.dayTotals[d][metric])}</td>)}
              <td className="table-cell text-center tabular-nums">{cell(view.total[metric])}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  )
}
