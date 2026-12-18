import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { saveLabelConfig } from '../services/valorAnadidoService'
import { apiErrorText } from '../utils/apiError'

const toNumber = (value) => (value === '' ? null : Number(value))
const digits = (value) => value.replace(/\D/g, '').slice(0, 7)

function Job({ title, hint, checked, onCheck, disabled, children }) {
  return (
    <div className={`rounded-xl border p-3 ${checked ? 'border-primary-200 bg-primary-50/30' : 'border-warm-100'}`}>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="cb mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onCheck(e.target.checked)} />
        <span>
          <span className="block text-sm font-semibold text-warm-800">{title}</span>
          <span className="block text-[11px] text-warm-400">{hint}</span>
        </span>
      </label>
      {checked && <div className="mt-2 flex flex-wrap gap-2 pl-6">{children}</div>}
    </div>
  )
}

const Field = ({ label, className = '', ...props }) => (
  <label className={`block text-[11px] text-warm-500 ${className}`}>
    {label}
    <input className="input-field mt-0.5 w-full text-sm" {...props} />
  </label>
)

/** Que se etiqueta y cuantas etiquetas. Llega prellenado con lo detectado y se puede corregir. */
export default function LabelConfigForm({ row, canEdit }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const { plan } = row
  const [form, setForm] = useState({
    boxes: plan.cajas.on, boxQty: String(plan.cajas.cantidad ?? row.cajas ?? ''),
    sku: plan.sku.on, skuCode: plan.sku.codigo, skuQty: String(plan.sku.cantidad ?? ''),
  })
  const set = (changes) => setForm((f) => ({ ...f, ...changes }))
  const locked = !canEdit || row.vaState === 'completed'

  const save = useMutation({
    mutationFn: () => saveLabelConfig(row.obc, {
      etiqueta_cajas: form.boxes, cajas_etiquetas: toNumber(form.boxQty),
      etiqueta_sku: form.sku, sku_codigo: form.skuCode, sku_etiquetas: toNumber(form.skuQty),
      cajas: row.cajas,
    }),
    onSuccess: (res) => {
      if (res.data.ok) toast.success(t('va.detail.saved'))
      else toast.error(t(`va.code.${res.data.code}`))
      qc.invalidateQueries({ queryKey: ['va-overview'] })
      qc.invalidateQueries({ queryKey: ['va-events', row.obc] })
    },
    onError: (err) => toast.error(apiErrorText(err, t)),
  })

  return (
    <div className="space-y-2">
      <div className="grid items-start gap-2 md:grid-cols-2">
        <Job title={t('va.detail.boxes')} hint={t('va.detail.boxesHint')} checked={form.boxes} disabled={locked} onCheck={(boxes) => set({ boxes })}>
          <Field label={t('va.detail.labelQty')} className="w-32" inputMode="numeric" disabled={locked} value={form.boxQty} onChange={(e) => set({ boxQty: digits(e.target.value) })} />
        </Job>
        <Job title={t('va.detail.sku')} hint={t('va.detail.skuHint')} checked={form.sku} disabled={locked} onCheck={(sku) => set({ sku })}>
          <Field label={t('va.detail.skuCode')} className="min-w-[180px] flex-1" maxLength={300} disabled={locked} value={form.skuCode} onChange={(e) => set({ skuCode: e.target.value })} />
          <Field label={t('va.detail.labelQty')} className="w-32" inputMode="numeric" disabled={locked} value={form.skuQty} onChange={(e) => set({ skuQty: digits(e.target.value) })} />
        </Job>
      </div>
      {row.vaState === 'completed' && <p className="text-[11px] text-warning-700">{t('va.detail.locked')}</p>}
      {!locked && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-warm-400">{t(plan.manual ? 'va.detail.manual' : 'va.detail.auto')}</span>
          <button type="button" className="btn-primary text-xs" disabled={save.isPending} onClick={() => save.mutate()}>{t('va.detail.save')}</button>
        </div>
      )}
    </div>
  )
}
