import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { getConfig, saveConfig } from './service'
import { metaPsOf, pisoPsOf } from './utils'
import { Field, INPUT } from './ui'

const DAYS = [6, 0, 1, 2, 3, 4, 5]
const GROUPS = [
  ['sprod.cfg.surtido', ['meta_obc', 'meta_cajas', 'piso_obc', 'piso_cajas', 'peso_obc', 'peso_caja', 'desc_error', 'tope_ps', 'horas_turno', 'factor_sabado']],
  ['sprod.cfg.validacion', ['val_meta_cajas', 'val_meta_obc']],
  ['sprod.cfg.bono', ['semana_inicio', 'pago_ps', 'pago_ps_acel', 'bolsa_cierre', 'candado_semanal', 'tope_semanal']],
]

/** Metas y reglas de puntos. Solo se abre con permiso de edicion del modulo. */
export default function MetasModal({ onClose }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const cfg = useQuery({ queryKey: ['sprod-config'], queryFn: getConfig, staleTime: 60 * 1000 })
  const [form, setForm] = useState(null)
  useEffect(() => { if (cfg.data?.data?.settings) setForm(cfg.data.data.settings) }, [cfg.data])

  const save = useMutation({
    mutationFn: () => saveConfig(Object.fromEntries(Object.entries(form).map(([k, v]) => [k, Number(v)]))),
    onSuccess: () => {
      toast.success(t('sprod.cfg.saved'))
      for (const k of ['sprod-config', 'sprod-surt', 'sprod-val', 'sprod-bono', 'sprod-day']) qc.invalidateQueries({ queryKey: [k] })
      onClose()
    },
    onError: (e) => toast.error(e?.response?.data?.error || t('toast.error')),
  })

  const nums = form ? Object.fromEntries(Object.entries(form).map(([k, v]) => [k, Number(v) || 0])) : null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={t('sprod.cfg.title')}>
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center border-b border-warm-100 px-5 py-3">
          <h2 className="text-sm font-bold text-warm-800">{t('sprod.cfg.title')}</h2>
          <button type="button" className="ml-auto rounded-md p-1 text-warm-400 hover:text-warm-700" aria-label={t('common.close')} onClick={onClose}><X size={16} /></button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {!form ? <p className="py-8 text-center text-sm text-warm-400">{t('common.loading')}</p> : GROUPS.map(([title, keys]) => (
            <section key={title}>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-warm-500">{t(title)}</h3>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                {keys.map((k) => (k === 'semana_inicio' ? (
                  <Field key={k} label={t('sprod.cfg.semana_inicio')} hint={t('sprod.cfg.semanaNote')}>
                    <select className={INPUT} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })}>
                      {DAYS.map((d) => <option key={d} value={d}>{t(`sprod.day.${d}`)}</option>)}
                    </select>
                  </Field>
                ) : (
                  <Field key={k} label={t(`sprod.cfg.${k}`)}>
                    <input type="number" min="0" step="any" className={INPUT} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
                  </Field>
                )))}
              </div>
              {title === 'sprod.cfg.surtido' && <p className="mt-2 text-[11px] text-warm-400">{t('sprod.cfg.psNote').replace('{meta}', metaPsOf(nums)).replace('{piso}', pisoPsOf(nums))}</p>}
              {title === 'sprod.cfg.validacion' && <p className="mt-2 text-[11px] text-warm-400">{t('sprod.cfg.valNote')}</p>}
            </section>
          ))}
        </div>
        <div className="flex justify-end gap-2 border-t border-warm-100 px-5 py-3">
          <button type="button" className="btn-ghost text-xs" onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className="btn-primary text-xs" disabled={!form || save.isPending} onClick={() => save.mutate()}>{t('common.save')}</button>
        </div>
      </div>
    </div>
  )
}
