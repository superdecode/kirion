import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Calendar, Download, PencilLine, Settings2 } from 'lucide-react'
import Header from '../../../core/components/layout/Header'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { useAuthStore } from '../../../core/stores/authStore'
import { getToday } from '../../../core/utils/dateFormat'
import { getPickerReport, getValidatorReport, getBono, getConfig } from '../productividad/service'
import { addDaysKey, weekStartOn, shortDay, pickerExportRows, validatorExportRows, bonoExportRows } from '../productividad/utils'
import { chipCls } from '../productividad/ui'
import ResumenPanel from '../productividad/ResumenPanel'
import SurtidoresPanel from '../productividad/SurtidoresPanel'
import DiasPanel from '../productividad/DiasPanel'
import ValidadoresPanel from '../productividad/ValidadoresPanel'
import BonoPanel from '../productividad/BonoPanel'
import MetasModal from '../productividad/MetasModal'
import CapturaModal from '../productividad/CapturaModal'

const TABS = ['resumen', 'surtidores', 'validadores', 'bono']
// Pestañas del reporte: estilo subrayado y cuadrado, distinto de los botones redondos de fecha.
const tabCls = (on) => `-mb-px rounded-t-lg border-b-2 px-4 py-2 text-xs font-bold transition-colors ${
  on ? 'border-accent-600 bg-accent-50 text-accent-700' : 'border-transparent text-warm-500 hover:bg-warm-50 hover:text-warm-700'}`

const DATE_CLS = 'rounded-lg border border-warm-200 px-2.5 py-1.5 text-xs outline-none focus:border-primary-400'

function presetsFor(today, startDow) {
  return [
    { key: 'today', label: 'common.today', from: today, to: today },
    { key: 'yesterday', label: 'common.yesterday', from: addDaysKey(today, -1), to: addDaysKey(today, -1) },
    { key: 'thisWeek', label: 'common.thisWeek', from: weekStartOn(today, startDow), to: addDaysKey(weekStartOn(today, startDow), 6) },
    { key: 'lastWeek', label: 'common.lastWeek', from: addDaysKey(weekStartOn(today, startDow), -7), to: addDaysKey(weekStartOn(today, startDow), -1) },
  ]
}

export default function SurtidoProductividad() {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const { hasPermission } = useAuthStore()
  const canEdit = hasPermission('surtido.productividad', 'actualizar')
  const today = getToday()
  // La semana de los reportes y del bono empieza el dia configurado (por defecto sabado, de sabado a viernes).
  const cfg = useQuery({ queryKey: ['sprod-config'], queryFn: getConfig, staleTime: 60 * 1000 })
  const startDow = cfg.data?.data?.settings?.semana_inicio ?? 6
  const presets = presetsFor(today, startDow)
  const [tab, setTab] = useState('resumen')
  const [sel, setSel] = useState({ key: 'thisWeek' })
  const range = sel.key === 'custom' ? sel : presets.find((p) => p.key === sel.key)
  const [capture, setCapture] = useState(null)
  const [metas, setMetas] = useState(false)

  const surt = useQuery({ queryKey: ['sprod-surt', range.from, range.to], queryFn: () => getPickerReport(range.from, range.to), staleTime: 15 * 1000 })
  const val = useQuery({ queryKey: ['sprod-val', range.from, range.to], queryFn: () => getValidatorReport(range.from, range.to), staleTime: 60 * 1000, retry: 0, enabled: tab !== 'bono' })
  // Bono: sin fechas elegidas, el servidor devuelve la semana de bono que contiene el fin del rango.
  const [bonoRange, setBonoRange] = useState(null)
  const bonoQuery = useQuery({
    queryKey: ['sprod-bono', bonoRange?.from ?? `week:${range.to}`, bonoRange?.to ?? startDow],
    queryFn: () => getBono(bonoRange?.from ?? null, bonoRange?.to ?? null, range.to),
    staleTime: 15 * 1000, enabled: tab === 'bono',
  })
  const bonoShown = bonoQuery.data?.data
  const bonoFrom = bonoRange?.from ?? bonoShown?.from ?? weekStartOn(range.to, startDow)
  const bonoTo = bonoRange?.to ?? bonoShown?.to ?? addDaysKey(bonoFrom, 6)

  const pickers = surt.data?.data
  const validators = val.data?.data
  const active = sel.key === 'custom' ? null : presets.find((p) => p.key === sel.key)
  const label = active ? t(active.label) : `${shortDay(range.from)} - ${shortDay(range.to)}`
  const custom = sel.key === 'custom'

  const doExport = async () => {
    try {
      const XLSX = await import('xlsx')
      const book = XLSX.utils.book_new()
      const add = (aoa, name) => XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(aoa), name)
      if (tab === 'bono' && bonoQuery.data?.data) add(bonoExportRows(bonoQuery.data.data, t), t('sprod.tab.bono'))
      else {
        if (pickers) add(pickerExportRows(pickers, t), t('sprod.tab.surtidores'))
        if (validators) add(validatorExportRows(validators, validators.settings.val_meta_cajas, t), t('sprod.tab.validadores'))
      }
      XLSX.writeFile(book, `productividad-surtido-${range.from}_${range.to}.xlsx`)
    } catch { toast.error(t('toast.error')) }
  }

  const actions = useMemo(() => (
    <div className="flex items-center gap-2">
      {canEdit && <button type="button" className="btn-ghost inline-flex items-center gap-1.5 text-xs" onClick={() => setMetas(true)}><Settings2 size={14} /> {t('sprod.cfg.open')}</button>}
      {canEdit && <button type="button" className="btn-primary inline-flex items-center gap-1.5 text-xs" onClick={() => setCapture(range.to)}><PencilLine size={14} /> {t('sprod.captura.open')}</button>}
      <button type="button" className="btn-ghost inline-flex items-center gap-1.5 text-xs" disabled={!pickers && !validators} onClick={doExport}><Download size={14} /> {t('sprod.export')}</button>
    </div>
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [canEdit, pickers, validators, tab, range, bonoQuery.data, t])

  return (
    <div className="flex h-full flex-col">
      <Header title={t('sprod.title')} subtitle={`${t('nav.surtido')} · ${label}`} actions={actions} />
      <div className="flex-1 overflow-y-auto">
        <div className="sticky top-0 z-[5] space-y-2 border-b border-warm-100 bg-white/80 px-6 py-3 backdrop-blur-lg">
          <div className="flex flex-wrap items-center gap-2">
            <Calendar className="h-4 w-4 shrink-0 text-warm-400" />
            {presets.map((p) => (
              <button key={p.key} type="button" aria-pressed={active?.key === p.key} className={chipCls(active?.key === p.key)} onClick={() => setSel({ key: p.key })}>{t(p.label)}</button>
            ))}
            <button type="button" aria-pressed={custom} className={chipCls(custom)} onClick={() => setSel({ key: 'custom', from: addDaysKey(today, -29), to: today })}>{t('common.customRange')}</button>
            {custom && (
              <>
                <input type="date" className={DATE_CLS} value={range.from} max={range.to} aria-label={t('sprod.from')} onChange={(e) => e.target.value && setSel((r) => ({ ...r, from: e.target.value }))} />
                <span className="text-xs text-warm-300">→</span>
                <input type="date" className={DATE_CLS} value={range.to} min={range.from} aria-label={t('sprod.to')} onChange={(e) => e.target.value && setSel((r) => ({ ...r, to: e.target.value }))} />
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-1 border-b border-warm-200" role="tablist">
            {TABS.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tabCls(tab === k)} onClick={() => setTab(k)}>{t(`sprod.tab.${k}`)}</button>
            ))}
          </div>
        </div>

        <div className="p-4">
          {tab === 'resumen' && <ResumenPanel pickers={pickers} validators={validators} />}
          {tab === 'surtidores' && (
            <div className="space-y-4">
              <DiasPanel dias={pickers?.dias} from={range.from} to={range.to} canEdit={canEdit} onEdit={setCapture} />
              <SurtidoresPanel report={pickers} canEdit={canEdit} onEdit={setCapture} />
            </div>
          )}
          {tab === 'validadores' && <ValidadoresPanel report={validators} />}
          {tab === 'bono' && <BonoPanel bono={bonoQuery.data?.data} range={{ from: bonoFrom, to: bonoTo }} onChange={setBonoRange} onShift={(d) => setBonoRange({ from: addDaysKey(bonoFrom, d), to: addDaysKey(bonoTo, d) })} />}
          {(surt.isError || val.isError) && <p className="mt-3 text-center text-xs text-danger-600">{t('toast.error')}</p>}
        </div>
      </div>
      {capture && <CapturaModal date={capture} onClose={() => setCapture(null)} />}
      {metas && <MetasModal onClose={() => setMetas(false)} />}
    </div>
  )
}
