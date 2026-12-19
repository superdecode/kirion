import { useToastStore } from '../../../core/stores/toastStore'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { Pencil } from 'lucide-react'
import { TH, TD, ExportTableButton, dmy, num, editedLabel } from './ui'
import { downloadTable, diasExportRows } from './utils'

const TIPO_CLS = { normal: 'bg-success-100 text-success-700', requiere_te: 'bg-warning-100 text-warning-700', sin_personal: 'bg-danger-100 text-danger-700', sin_meta: 'bg-warm-100 text-warm-500' }
const pct = (v) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`)

/** Meta del dia (total del equipo) contra lo surtido: avance, tipo de dia (normal o requiere horas extra) y nota. */
export default function DiasPanel({ dias, from, to, canEdit, onEdit }) {
  const { t } = useI18nStore()
  if (!dias || dias.length === 0) return null
  const exportTable = () => downloadTable(diasExportRows(dias, t), t('sprod.dias.title'), `metas-dia_${from}_${to}.xlsx`)
    .catch(() => useToastStore.getState().error(t('toast.error')))
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-warm-100 px-4 py-3">
        <h3 className="text-sm font-bold text-warm-700">{t('sprod.dias.title')}</h3>
        <span className="text-[11px] text-warm-400">{t('sprod.dias.sub')}</span>
        <span className="ml-auto"><ExportTableButton label={t('sprod.exportTable')} onExport={exportTable} /></span>
      </div>
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 border-b border-warm-100 bg-warm-50">
            <tr>
              <th className={TH}>{t('sprod.col.fecha')}</th>
              <th className={`${TH} text-right`}>{t('sprod.dias.metaObc')}</th><th className={`${TH} text-right`}>{t('sprod.dias.metaCajas')}</th>
              <th className={`${TH} text-right`}>{t('sprod.dias.realObc')}</th><th className={`${TH} text-right`}>{t('sprod.dias.realCajas')}</th>
              <th className={`${TH} text-right`}>{t('sprod.dias.avance')}</th><th className={`${TH} text-right`}>{t('sprod.dias.presentes')}</th>
              <th className={`${TH} text-right`}>{t('sprod.dias.indice')}</th><th className={TH}>{t('sprod.dias.tipo')}</th>
              <th className={TH}>{t('sprod.dias.completa')}</th><th className={TH}>{t('sprod.col.obs')}</th><th className={TH}>{t('sprod.dias.editado')}</th>{canEdit && <th className={TH} />}
            </tr>
          </thead>
          <tbody className="divide-y divide-warm-50">
            {dias.map((d) => (
              <tr key={d.fecha} className="table-row">
                <td className={`${TD} whitespace-nowrap tabular-nums text-warm-600`}>{dmy(d.fecha)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(d.meta_obc)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(d.meta_cajas)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(d.real_obc)}</td>
                <td className={`${TD} text-right font-semibold tabular-nums`}>{num(d.real_cajas)}</td>
                <td className={`${TD} text-right tabular-nums`}>{pct(d.avance_cajas)}</td>
                <td className={`${TD} text-right tabular-nums`}>{num(d.presentes)}</td>
                <td className={`${TD} text-right tabular-nums`}>{d.indice_carga === null ? '—' : d.indice_carga.toFixed(2)}</td>
                <td className={TD}><span className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold ${TIPO_CLS[d.tipo]}`}>{t(`sprod.dias.tipo.${d.tipo}`)}</span></td>
                <td className={TD}>{d.completa === null ? <span className="text-warm-300">—</span> : (
                  <span className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${d.completa ? 'bg-success-100 text-success-700' : 'bg-danger-100 text-danger-700'}`}>{t(d.completa ? 'sprod.si' : 'sprod.no')}</span>)}</td>
                <td className={`${TD} max-w-[260px] truncate text-warm-500`} title={d.nota ?? ''}>{d.nota ?? ''}</td>
                <td className={`${TD} whitespace-nowrap text-[11px] text-warm-400`}>{editedLabel(d.editado_por, d.editado_en)}</td>
                {canEdit && <td className={TD}><button type="button" aria-label={t('sprod.edit')} title={t('sprod.edit')} className="rounded-md p-1 text-warm-300 hover:text-primary-600" onClick={() => onEdit(d.fecha)}><Pencil size={13} /></button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
