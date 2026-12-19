import { useState } from 'react'
import { Download, Loader2, ListChecks } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { getToday } from '../../../core/utils/dateFormat'
import { buildDepuradoraRows, depuradoraHeaders } from '../utils/depuradoraExport'

const CHOICES = ['dejar', 'eliminar']

/**
 * Depuradora del lote: cuando algunas ordenes ya estan validadas en el sistema, separa las que se pueden
 * guardar de las que ya estan, y deja decidir por orden si se dejan en el borrador o se eliminan de el.
 */
export default function LoteDepuradoraModal({
  isOpen, toSave, conflicts, decisions, onDecision, onSetAll, onApply, onClose, isPending,
}) {
  const { t } = useI18nStore()
  const [exporting, setExporting] = useState(false)
  const hasSave = toSave.length > 0

  const exportInfo = async () => {
    setExporting(true)
    try {
      const XLSX = await import('xlsx')
      const sheet = XLSX.utils.aoa_to_sheet([depuradoraHeaders(t), ...buildDepuradoraRows({ toSave, conflicts, decisions }, t)])
      const book = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(book, sheet, t('surtido.lote.depura.title'))
      XLSX.writeFile(book, `depuracion-lote-${getToday()}.xlsx`)
    } catch {
      useToastStore.getState().error(t('toast.error'))
    } finally {
      setExporting(false)
    }
  }
  const label = hasSave
    ? t('surtido.lote.depura.guardar').replace('{n}', toSave.length)
    : t('surtido.lote.depura.aplicar')

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('surtido.lote.depura.title')}
      icon={ListChecks}
      size="lg"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button onClick={exportInfo} disabled={exporting || isPending} className="btn-secondary mr-auto inline-flex items-center gap-1.5 text-sm">
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}{t('surtido.lote.depura.exportar')}
          </button>
          <button onClick={onClose} disabled={isPending} className="btn-secondary text-sm">{t('common.cancel')}</button>
          <button onClick={onApply} disabled={isPending} className="btn-primary inline-flex items-center gap-2 text-sm disabled:opacity-40">
            {isPending && <Loader2 size={13} className="animate-spin" />}{label}
          </button>
        </div>
      }
    >
      <p className="text-sm leading-relaxed text-warm-700">{t('surtido.lote.depura.intro')}</p>

      <section className="mt-3">
        <h3 className="mb-1 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-success-700">
          {t('surtido.lote.depura.porGuardar')} <span className="rounded-full bg-success-100 px-1.5 text-[11px]">{toSave.length}</span>
        </h3>
        {toSave.length === 0 ? (
          <p className="rounded-xl border border-warm-100 px-3 py-2 text-xs text-warm-400">{t('surtido.lote.depura.nadaPorGuardar')}</p>
        ) : (
          <ul className="max-h-40 divide-y divide-warm-50 overflow-auto rounded-xl border border-warm-100">
            {toSave.map((o) => (
              <li key={o.obc} className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs">
                <span className="font-mono font-semibold text-warm-800">{o.obc}</span>
                <span className="tabular-nums text-warm-500">{o.boxes} {t('surtido.lote.depura.cajas')}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-3">
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-warning-700">
            {t('surtido.lote.depura.yaValidadas')} <span className="rounded-full bg-warning-100 px-1.5 text-[11px]">{conflicts.length}</span>
          </h3>
          <div className="ml-auto flex gap-1">
            {CHOICES.map((c) => (
              <button key={c} type="button" onClick={() => onSetAll(c)} className="rounded-lg border border-warm-200 px-2 py-0.5 text-[11px] font-semibold text-warm-600 hover:bg-warm-50">
                {t(`surtido.lote.depura.todas.${c}`)}
              </button>
            ))}
          </div>
        </div>
        <ul className="max-h-56 divide-y divide-warm-50 overflow-auto rounded-xl border border-warning-200 bg-warning-50/40">
          {conflicts.map((o) => (
            <li key={o.outbound_order_no} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-xs">
              <div className="min-w-0 flex-1">
                <p className="font-mono font-semibold text-warm-800">{o.outbound_order_no}</p>
                <p className="text-[11px] text-warm-500">
                  {o.operator ? `${o.operator} · ` : ''}{o.total_scanned}/{o.total_expected} {t('surtido.lote.depura.cajas')} · {t('surtido.lote.depura.enBorrador')}: {o.draftBoxes}
                </p>
              </div>
              <div role="radiogroup" className="flex overflow-hidden rounded-lg border border-warm-200 bg-white">
                {CHOICES.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={decisions[o.outbound_order_no] === c}
                    onClick={() => onDecision(o.outbound_order_no, c)}
                    className={`px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      decisions[o.outbound_order_no] === c
                        ? (c === 'eliminar' ? 'bg-danger-100 text-danger-700' : 'bg-primary-100 text-primary-700')
                        : 'text-warm-500 hover:bg-warm-50'}`}>
                    {t(`surtido.lote.depura.${c}`)}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-[11px] leading-relaxed text-warm-400">{t('surtido.lote.depura.nota')}</p>
      </section>
    </Modal>
  )
}
