import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { TH, TD, EmptyRow, ExportTableButton, dmy, num, chipCls } from './ui'
import { downloadTable, bonoExportRows } from './utils'

const ESTATUS_CLS = { paga: 'bg-success-100 text-success-700', no_participa: 'bg-warm-100 text-warm-500', sin_captura: 'bg-warm-100 text-warm-500' }

/** Bono semanal estimado (lunes a sabado) con las reglas del Excel: candado por promedio, faltas y tope. */
export default function BonoPanel({ range, onChange, onShift, bono }) {
  const { t } = useI18nStore()
  const people = bono?.people ?? []
  const exportTable = () => downloadTable(bonoExportRows(bono, t), t('sprod.tab.bono'), `bono_${bono.from}_${bono.to}.xlsx`)
    .catch(() => useToastStore.getState().error(t('toast.error')))
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-warm-100 px-4 py-3">
        <button type="button" className={chipCls(false)} aria-label={t('sprod.prevWeek')} onClick={() => onShift(-7)}><ChevronLeft size={14} /></button>
        <button type="button" className={chipCls(false)} aria-label={t('sprod.nextWeek')} onClick={() => onShift(7)}><ChevronRight size={14} /></button>
        <input type="date" className="rounded-lg border border-warm-200 px-2.5 py-1.5 text-xs outline-none focus:border-primary-400" value={range.from} max={range.to} aria-label={t('sprod.from')} onChange={(e) => e.target.value && onChange({ ...range, from: e.target.value })} />
        <span className="text-xs text-warm-300">→</span>
        <input type="date" className="rounded-lg border border-warm-200 px-2.5 py-1.5 text-xs outline-none focus:border-primary-400" value={range.to} min={range.from} aria-label={t('sprod.to')} onChange={(e) => e.target.value && onChange({ ...range, to: e.target.value })} />
        <div className="ml-auto flex items-center gap-4 text-xs text-warm-500">
          <ExportTableButton label={t('sprod.exportTable')} disabled={people.length === 0} onExport={exportTable} />
          <span>{t('sprod.bono.pagar')}: <b className="text-warm-800">${num(bono?.total ?? 0, 2)}</b></span>
          <span>{t('sprod.bono.conBono')}: <b className="text-warm-800">{bono?.paying ?? 0}</b></span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="border-b border-warm-100 bg-warm-50">
            <tr>
              <th className={TH}>{t('sprod.col.surtidor')}</th><th className={`${TH} text-right`}>{t('sprod.bono.bono')}</th><th className={TH}>{t('sprod.col.estatus')}</th>
              <th className={`${TH} text-right`}>{t('sprod.bono.psPromedio')}</th><th className={`${TH} text-right`}>{t('sprod.bono.productividad')}</th>
              <th className={`${TH} text-right`}>{t('sprod.bono.compromiso')}</th><th className={`${TH} text-right`}>{t('sprod.bono.dias')}</th>
              <th className={`${TH} text-right`}>{t('sprod.bono.faltas')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-warm-50">
            {people.length === 0 && <EmptyRow cols={8} text={t('sprod.empty.bono')} />}
            {people.map((p) => (
              <tr key={p.picker_key} className="table-row">
                <td className={`${TD} font-semibold text-warm-800`}>{p.picker}</td>
                <td className={`${TD} text-right font-bold tabular-nums`}>${num(p.bono, 2)}</td>
                <td className={TD}><span className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold ${ESTATUS_CLS[p.estatus] ?? 'bg-danger-100 text-danger-700'}`}>{t(`sprod.estatus.${p.estatus}`)}</span></td>
                <td className={`${TD} text-right tabular-nums`}>{num(p.ps_promedio, 1)}</td>
                <td className={`${TD} text-right tabular-nums`}>${num(p.productividad, 2)}</td>
                <td className={`${TD} text-right tabular-nums`}>${num(p.compromiso, 2)}</td>
                <td className={`${TD} text-right tabular-nums`}>{p.dias_trabajados}</td>
                <td className={`${TD} text-right tabular-nums`}>{p.faltas}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-warm-100 px-4 py-2 text-[11px] text-warm-400">{t('sprod.bono.note')}</p>
    </div>
  )
}
