import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { getPickers, getPickerReport, saveCaptura } from './service'
import { ASISTENCIA } from './utils'
import { INPUT, TH, TD } from './ui'

const blank = (id) => ({ picker_id: id, obc: '', cajas: '', errores: '', horas_te: '', asistencia: 'Asistió', observaciones: '' })

/** Captura del dia: una fila por surtidor activo, con lo ya guardado para esa fecha. */
export default function CapturaModal({ date: initialDate, onClose }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [date, setDate] = useState(initialDate)
  const pickers = useQuery({ queryKey: ['sprod-pickers'], queryFn: getPickers })
  const day = useQuery({ queryKey: ['sprod-surt', date, date], queryFn: () => getPickerReport(date, date), staleTime: 0 })
  const active = useMemo(() => (pickers.data?.data ?? []).filter((p) => p.activo), [pickers.data])
  const [rows, setRows] = useState({})

  useEffect(() => {
    const saved = new Map((day.data?.data?.rows ?? []).map((r) => [r.picker_id, r]))
    const next = {}
    for (const p of active) {
      const s = saved.get(p.id)
      next[p.id] = s ? { picker_id: p.id, obc: s.obc, cajas: s.cajas, errores: s.errores, horas_te: s.horas_te, asistencia: s.asistencia, observaciones: s.observaciones ?? '' } : blank(p.id)
    }
    setRows(next)
  }, [active, day.data])

  const set = (id, key, value) => setRows((r) => ({ ...r, [id]: { ...r[id], [key]: value } }))
  const touched = (r) => r.obc !== '' || r.cajas !== '' || r.errores !== '' || r.horas_te !== '' || r.observaciones !== '' || r.asistencia !== 'Asistió'

  const save = useMutation({
    mutationFn: () => saveCaptura(Object.values(rows).filter(touched).map((r) => ({ ...r, fecha: date }))),
    onSuccess: (res) => {
      toast.success(t('sprod.captura.saved').replace('{n}', res?.data?.saved ?? 0))
      qc.invalidateQueries({ queryKey: ['sprod-surt'] }); qc.invalidateQueries({ queryKey: ['sprod-bono'] })
      onClose()
    },
    onError: (e) => toast.error(e?.response?.data?.error || t('toast.error')),
  })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={t('sprod.captura.title')}>
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center gap-3 border-b border-warm-100 px-5 py-3">
          <h2 className="text-sm font-bold text-warm-800">{t('sprod.captura.title')}</h2>
          <input type="date" className="rounded-lg border border-warm-200 px-2.5 py-1.5 text-xs" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label={t('sprod.col.fecha')} />
          <button type="button" className="ml-auto rounded-md p-1 text-warm-400 hover:text-warm-700" aria-label={t('common.close')} onClick={onClose}><X size={16} /></button>
        </div>
        <div className="flex-1 overflow-auto">
          {active.length === 0 ? <p className="py-12 text-center text-sm text-warm-400">{t('sprod.captura.sinSurtidores')}</p> : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-warm-50"><tr>
                <th className={TH}>{t('sprod.col.surtidor')}</th><th className={TH}>OBC</th><th className={TH}>{t('sprod.col.cajas')}</th><th className={TH}>{t('sprod.col.errores')}</th>
                <th className={TH}>{t('sprod.col.te')}</th><th className={TH}>{t('sprod.col.asistencia')}</th><th className={TH}>{t('sprod.col.obs')}</th>
              </tr></thead>
              <tbody className="divide-y divide-warm-50">
                {active.map((p) => {
                  const r = rows[p.id] ?? blank(p.id)
                  return (
                    <tr key={p.id}>
                      <td className={`${TD} font-semibold text-warm-800`}>{p.nombre}</td>
                      {['obc', 'cajas', 'errores'].map((k) => (
                        <td key={k} className={TD}><input type="number" min="0" step="1" className={`${INPUT} w-20`} aria-label={`${p.nombre} ${k}`} value={r[k]} onChange={(e) => set(p.id, k, e.target.value)} /></td>
                      ))}
                      <td className={TD}><input type="number" min="0" max="24" step="0.5" className={`${INPUT} w-16`} aria-label={`${p.nombre} TE`} value={r.horas_te} onChange={(e) => set(p.id, 'horas_te', e.target.value)} /></td>
                      <td className={TD}><select className={INPUT} aria-label={`${p.nombre} ${t('sprod.col.asistencia')}`} value={r.asistencia} onChange={(e) => set(p.id, 'asistencia', e.target.value)}>{ASISTENCIA.map((a) => <option key={a}>{a}</option>)}</select></td>
                      <td className={TD}><input className={`${INPUT} min-w-[140px]`} maxLength={500} aria-label={`${p.nombre} ${t('sprod.col.obs')}`} value={r.observaciones} onChange={(e) => set(p.id, 'observaciones', e.target.value)} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-warm-100 px-5 py-3">
          <button type="button" className="btn-ghost text-xs" onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className="btn-primary text-xs" disabled={save.isPending || active.length === 0} onClick={() => save.mutate()}>{t('common.save')}</button>
        </div>
      </div>
    </div>
  )
}
