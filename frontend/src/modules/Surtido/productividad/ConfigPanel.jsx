import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Save } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { getConfig, saveConfig, getPickers, createPicker, updatePicker } from './service'
import { metaPsOf, pisoPsOf } from './utils'
import { Field, INPUT, TH, TD } from './ui'

const SURTIDO_FIELDS = ['meta_obc', 'meta_cajas', 'piso_obc', 'piso_cajas', 'peso_obc', 'peso_caja', 'desc_error', 'tope_ps', 'horas_turno', 'factor_sabado']
const BONO_FIELDS = ['pago_ps', 'pago_ps_acel', 'bolsa_cierre', 'pago_hora_te', 'candado_semanal', 'tope_semanal']
const VAL_FIELDS = ['val_meta_cajas', 'val_meta_obc']

/** Metas, pesos y plantilla: ajuste rapido de lo que antes vivia en la hoja Configuracion del Excel. */
export default function ConfigPanel({ canEdit }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const cfg = useQuery({ queryKey: ['sprod-config'], queryFn: getConfig, staleTime: 60 * 1000 })
  const pickers = useQuery({ queryKey: ['sprod-pickers'], queryFn: getPickers, staleTime: 30 * 1000 })
  const [form, setForm] = useState(null)
  const [newName, setNewName] = useState('')

  useEffect(() => { if (cfg.data?.data?.settings) setForm(cfg.data.data.settings) }, [cfg.data])

  const save = useMutation({
    mutationFn: () => saveConfig(Object.fromEntries(Object.entries(form).map(([k, v]) => [k, Number(v)]))),
    onSuccess: () => { toast.success(t('sprod.config.saved')); qc.invalidateQueries({ queryKey: ['sprod-config'] }); qc.invalidateQueries({ queryKey: ['sprod-surt'] }); qc.invalidateQueries({ queryKey: ['sprod-val'] }); qc.invalidateQueries({ queryKey: ['sprod-bono'] }) },
    onError: (e) => toast.error(e?.response?.data?.error || t('toast.error')),
  })
  const add = useMutation({
    mutationFn: () => createPicker({ nombre: newName }),
    onSuccess: () => { setNewName(''); qc.invalidateQueries({ queryKey: ['sprod-pickers'] }) },
    onError: (e) => toast.error(e?.response?.data?.error || t('toast.error')),
  })
  const patch = useMutation({
    mutationFn: ({ p, changes }) => updatePicker(p.id, { ...p, ...changes }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sprod-pickers'] }),
    onError: (e) => toast.error(e?.response?.data?.error || t('toast.error')),
  })

  if (!form) return <p className="py-10 text-center text-sm text-warm-400">{t('common.loading')}</p>
  const numeric = (k) => (
    <Field key={k} label={t(`sprod.cfg.${k}`)}>
      <input type="number" min="0" step="any" className={INPUT} disabled={!canEdit} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
    </Field>
  )
  const asNums = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, Number(v) || 0]))

  const group = (title, keys, note) => (
    <div className="card p-5">
      <h3 className="mb-3 text-sm font-bold text-warm-700">{title}</h3>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">{keys.map(numeric)}</div>
      {note && <p className="mt-3 text-[11px] text-warm-400">{note}</p>}
    </div>
  )

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {group(t('sprod.cfg.surtido'), SURTIDO_FIELDS, t('sprod.cfg.psNote').replace('{meta}', metaPsOf(asNums)).replace('{piso}', pisoPsOf(asNums)))}
        {group(t('sprod.cfg.validacion'), VAL_FIELDS, t('sprod.cfg.valNote'))}
        {group(t('sprod.cfg.bono'), BONO_FIELDS)}

        <div className="card p-5">
          <h3 className="mb-3 text-sm font-bold text-warm-700">{t('sprod.cfg.plantilla')}</h3>
          {canEdit && (
            <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newName.trim()) add.mutate() }}>
              <input className={INPUT} placeholder={t('sprod.cfg.nuevoSurtidor')} aria-label={t('sprod.cfg.nuevoSurtidor')} maxLength={120} value={newName} onChange={(e) => setNewName(e.target.value)} />
              <button type="submit" className="btn-primary inline-flex items-center gap-1 text-xs" disabled={!newName.trim() || add.isPending}><Plus size={13} /> {t('sprod.cfg.agregar')}</button>
            </form>
          )}
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full text-xs">
              <thead><tr><th className={TH}>{t('sprod.col.surtidor')}</th><th className={TH}>{t('sprod.cfg.maquila')}</th><th className={TH}>{t('sprod.cfg.bonoSi')}</th><th className={TH}>{t('sprod.cfg.activo')}</th></tr></thead>
              <tbody className="divide-y divide-warm-50">
                {(pickers.data?.data ?? []).map((p) => (
                  <tr key={p.id} className={p.activo ? '' : 'opacity-50'}>
                    <td className={`${TD} font-semibold text-warm-800`}>{p.nombre}</td>
                    <td className={TD}><input type="checkbox" disabled={!canEdit} aria-label={t('sprod.cfg.maquila')} checked={p.tipo === 'maquila'} onChange={(e) => patch.mutate({ p, changes: { tipo: e.target.checked ? 'maquila' : 'interno' } })} /></td>
                    <td className={TD}><input type="checkbox" disabled={!canEdit || p.tipo === 'maquila'} aria-label={t('sprod.cfg.bonoSi')} checked={p.participa_bono} onChange={(e) => patch.mutate({ p, changes: { participa_bono: e.target.checked } })} /></td>
                    <td className={TD}><input type="checkbox" disabled={!canEdit} aria-label={t('sprod.cfg.activo')} checked={p.activo} onChange={(e) => patch.mutate({ p, changes: { activo: e.target.checked } })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {canEdit && (
        <div className="flex justify-end">
          <button type="button" className="btn-primary inline-flex items-center gap-1.5 text-xs" disabled={save.isPending} onClick={() => save.mutate()}><Save size={14} /> {t('common.save')}</button>
        </div>
      )}
    </div>
  )
}
