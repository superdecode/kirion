import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { getDay, saveDay } from './service'
import { ASISTENCIA } from './utils'
import { INPUT, TH, TD, Field, num, editedLabel } from './ui'

const NO_SPIN = '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none'

/**
 * Captura del dia, minima: meta del dia, y asistencia y errores por surtidor.
 * OBC y cajas se leen de la asignacion de ordenes y no se capturan.
 */
export default function CapturaModal({ date: initialDate, onClose }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [date, setDate] = useState(initialDate)
  const day = useQuery({ queryKey: ['sprod-day', date], queryFn: () => getDay(date), staleTime: 0 })
  const [rows, setRows] = useState([])
  const [meta, setMeta] = useState({ obc: '', cajas: '', nota: '' })

  useEffect(() => {
    const d = day.data?.data
    if (!d) return
    setRows(d.rows.map((r) => ({ ...r })))
    setMeta({ obc: d.meta_obc ?? '', cajas: d.meta_cajas ?? '', nota: d.nota ?? '' })
  }, [day.data])

  const set = (i, key, value) => setRows((all) => all.map((r, j) => (j === i ? { ...r, [key]: value } : r)))
  const d = day.data?.data
  const hasMetaSaved = Boolean(d?.meta_editado_por || d?.meta_editado_en)
  const showEdited = rows.some((r) => r.editado_por || r.editado_en)

  const save = useMutation({
    mutationFn: () => saveDay({
      fecha: date, meta_obc: meta.obc === '' ? null : Number(meta.obc), meta_cajas: meta.cajas === '' ? null : Number(meta.cajas), nota: meta.nota,
      rows: rows.map((r) => ({ nombre: r.nombre, errores: r.errores === '' ? 0 : Number(r.errores), asistencia: r.asistencia, observaciones: r.observaciones })),
    }),
    onSuccess: () => {
      toast.success(t('sprod.captura.saved'))
      qc.invalidateQueries({ queryKey: ['sprod-surt'] }); qc.invalidateQueries({ queryKey: ['sprod-bono'] }); qc.invalidateQueries({ queryKey: ['sprod-day'] })
      onClose()
    },
    onError: (e) => toast.error(e?.response?.data?.error || t('toast.error')),
  })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={t('sprod.captura.title')}>
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center gap-3 border-b border-warm-100 px-5 py-3">
          <h2 className="text-sm font-bold text-warm-800">{t('sprod.captura.title')}</h2>
          <input type="date" className="rounded-lg border border-warm-200 px-2.5 py-1.5 text-xs" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label={t('sprod.col.fecha')} />
          <button type="button" className="ml-auto rounded-md p-1 text-warm-400 hover:text-warm-700" aria-label={t('common.close')} onClick={onClose}><X size={16} /></button>
        </div>

        <section className="border-b border-warm-100 bg-warm-50/60 px-5 py-4">
          <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-xs font-bold text-warm-700">{t('sprod.captura.metaTitle')}</h3>
            <span className="text-[11px] text-warm-400">
              {hasMetaSaved ? `${t('sprod.captura.editadoMeta')}: ${editedLabel(d.meta_editado_por, d.meta_editado_en)}` : t('sprod.captura.sinMeta')}
            </span>
            <span className="ml-auto flex items-center gap-3 text-[11px] font-semibold">
              {d?.ultima_meta && meta.obc === '' && meta.cajas === '' && (
                <button type="button" className="text-primary-600 hover:underline" onClick={() => setMeta({ ...meta, obc: d.ultima_meta.meta_obc, cajas: d.ultima_meta.meta_cajas })}>
                  {t('sprod.captura.usarUltima').replace('{obc}', d.ultima_meta.meta_obc).replace('{cajas}', d.ultima_meta.meta_cajas)}
                </button>
              )}
              {(meta.obc !== '' || meta.cajas !== '' || meta.nota !== '') && (
                <button type="button" className="text-danger-600 hover:underline" onClick={() => setMeta({ obc: '', cajas: '', nota: '' })}>{t('sprod.captura.quitarMeta')}</button>
              )}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[9rem_9rem_1fr]">
            <Field label={t('sprod.captura.metaObc')}>
              <input type="number" min="1" step="1" className={`${INPUT} ${NO_SPIN}`} value={meta.obc} onChange={(e) => setMeta({ ...meta, obc: e.target.value })} />
            </Field>
            <Field label={t('sprod.captura.metaCajas')}>
              <input type="number" min="1" step="1" className={`${INPUT} ${NO_SPIN}`} value={meta.cajas} onChange={(e) => setMeta({ ...meta, cajas: e.target.value })} />
            </Field>
            <div className="col-span-2 sm:col-span-1">
              <Field label={t('sprod.captura.nota')}>
                <input className={INPUT} maxLength={500} placeholder={t('sprod.captura.notaEjemplo')} value={meta.nota} onChange={(e) => setMeta({ ...meta, nota: e.target.value })} />
              </Field>
            </div>
          </div>
        </section>

        <div className="flex-1 overflow-auto">
          {rows.length === 0 ? <p className="py-12 text-center text-sm text-warm-400">{day.isLoading ? t('common.loading') : t('sprod.captura.sinSurtidores')}</p> : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10 bg-warm-50 shadow-[0_1px_0_0_theme(colors.warm.100)]"><tr>
                <th className={TH}>{t('sprod.col.surtidor')}</th><th className={`${TH} text-right`}>OBC</th><th className={`${TH} text-right`}>{t('sprod.col.cajas')}</th>
                <th className={TH}>{t('sprod.col.asistencia')}</th><th className={`${TH} text-center`}>{t('sprod.col.errores')}</th><th className={TH}>{t('sprod.col.obs')}</th>
                {showEdited && <th className={TH}>{t('sprod.dias.editado')}</th>}
              </tr></thead>
              <tbody className="divide-y divide-warm-50">
                {rows.map((r, i) => (
                  <tr key={r.nombre} className="hover:bg-warm-50/50">
                    <td className={`${TD} whitespace-nowrap font-semibold text-warm-800`}>{r.nombre}</td>
                    <td className={`${TD} text-right tabular-nums text-warm-500`}>{num(r.obc)}</td>
                    <td className={`${TD} text-right tabular-nums text-warm-500`}>{num(r.cajas)}</td>
                    <td className={`${TD} w-44`}>
                      <select className={`${INPUT} ${r.asistencia === 'Asistió' ? '' : '!border-warning-300 !bg-warning-50 font-semibold'}`} aria-label={`${r.nombre} ${t('sprod.col.asistencia')}`} value={r.asistencia} onChange={(e) => set(i, 'asistencia', e.target.value)}>{ASISTENCIA.map((a) => <option key={a}>{a}</option>)}</select>
                    </td>
                    <td className={`${TD} w-20`}><input type="number" min="0" step="1" className={`${INPUT} text-center ${NO_SPIN}`} aria-label={`${r.nombre} ${t('sprod.col.errores')}`} value={r.errores} onChange={(e) => set(i, 'errores', e.target.value)} /></td>
                    <td className={TD}><input className={`${INPUT} min-w-[160px]`} maxLength={500} aria-label={`${r.nombre} ${t('sprod.col.obs')}`} value={r.observaciones} onChange={(e) => set(i, 'observaciones', e.target.value)} /></td>
                    {showEdited && <td className={`${TD} whitespace-nowrap text-[11px] text-warm-400`}>{editedLabel(r.editado_por, r.editado_en)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-warm-100 px-5 py-3">
          <p className="max-w-md text-[11px] leading-snug text-warm-400">{t('sprod.captura.note')}</p>
          <div className="flex gap-2">
            <button type="button" className="btn-ghost text-xs" onClick={onClose}>{t('common.cancel')}</button>
            <button type="button" className="btn-primary text-xs" disabled={save.isPending || !d} onClick={() => save.mutate()}>{t('common.save')}</button>
          </div>
        </div>
      </div>
    </div>
  )
}
