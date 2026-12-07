import React, { useState, useRef, useEffect, useMemo } from 'react'
import Modal from '../../../core/components/common/Modal'
import {
  Crosshair, Search, X, ScanBarcode, Loader2, CheckSquare, Square,
  FileSearch, Truck, User, FileText, Package, AlertTriangle,
} from 'lucide-react'
import { getOutboundDetail, getInventoryList } from '../../WmsHub/services/googleSheetsService'
import { normalizeCodeFast } from '../../Shared/Wms/normalizeCode'
import { createRastreoOrden } from '../../../core/services/rastreoService'
import { useI18nStore } from '../../../core/stores/i18nStore'

function getOrderBoxCode(box) {
  return String(box?.customizeCode || box?.boxType || '').trim()
}

function getOrderBoxKey(box) {
  const code = normalizeCodeFast(getOrderBoxCode(box))
  return `${code || 'row'}:${box?._rowIndex ?? ''}`
}

function formatDuplicateDate(value) {
  if (!value) return '—'
  try {
    return new Date(value).toLocaleString('es-MX', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return String(value)
  }
}

export default function NuevaOrdenRastreoModal({ isOpen, onClose, usuarios = [], onCreated }) {
  const { t } = useI18nStore()
  const [tab, setTab] = useState('con_orden')
  const [obc, setObc] = useState('')
  const [boxSearch, setBoxSearch] = useState('')
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [outboundDetail, setOutboundDetail] = useState(null)
  const [selectedBoxes, setSelectedBoxes] = useState(new Set())
  const [manualCajas, setManualCajas] = useState([])
  const [scanInput, setScanInput] = useState('')
  const [asignadoA, setAsignadoA] = useState('')
  const [notas, setNotas] = useState('')
  const [invMap, setInvMap] = useState(null)
  const [loadingInv, setLoadingInv] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [duplicateWarning, setDuplicateWarning] = useState(null)
  const scanRef = useRef(null)

  useEffect(() => {
    if (!isOpen || invMap) return
    setLoadingInv(true)
    getInventoryList()
      .then(res => {
        const map = {}
        ;(res?.data?.records || res?.data || []).forEach(item => {
          const barcode = normalizeCodeFast(item.customizeBarcode || '')
          const boxType = normalizeCodeFast(item.boxType || '')
          const customizeCode = normalizeCodeFast(item.customizeCode || '')
          if (barcode) map[barcode] = item
          if (boxType) map[boxType] = item
          if (customizeCode) map[customizeCode] = item
        })
        setInvMap(map)
      })
      .catch(() => setInvMap({}))
      .finally(() => setLoadingInv(false))
  }, [isOpen])

  const orderBoxes = useMemo(
    () => (outboundDetail?.packageList || []).map((box, index) => ({ ...box, _rowIndex: index })),
    [outboundDetail]
  )

  const visibleBoxes = useMemo(() => {
    const list = orderBoxes
    const q = boxSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter(b =>
      b.customizeCode?.toLowerCase().includes(q) ||
      b.boxType?.toLowerCase().includes(q) ||
      invMap?.[normalizeCodeFast(b.customizeCode || '')]?.cellNo?.toLowerCase().includes(q) ||
      invMap?.[normalizeCodeFast(b.boxType || '')]?.cellNo?.toLowerCase().includes(q)
    )
  }, [orderBoxes, boxSearch, invMap])

  const outboundBoxTotal = outboundDetail?.outboundBoxCount ?? outboundDetail?.packageList?.length ?? outboundDetail?.outboundBoxList?.length ?? 0

  function reset() {
    setTab('con_orden')
    setObc('')
    setOutboundDetail(null)
    setSelectedBoxes(new Set())
    setManualCajas([])
    setScanInput('')
    setAsignadoA('')
    setNotas('')
    setError('')
    setBoxSearch('')
    setDuplicateWarning(null)
  }

  async function handleLoadObc() {
    if (!obc.trim()) return
    setLoadingDetail(true)
    setError('')
    setOutboundDetail(null)
    setSelectedBoxes(new Set())
    try {
      const res = await getOutboundDetail(obc.trim().toUpperCase())
      if (!res?.data) { setError('Orden no encontrada en el sistema'); return }
      setOutboundDetail(res.data)
      const allCodes = new Set((res.data.packageList || [])
        .map((box, index) => ({ ...box, _rowIndex: index }))
        .filter(getOrderBoxCode)
        .map(getOrderBoxKey)
        .filter(Boolean))
      setSelectedBoxes(allCodes)
    } catch (err) {
      setError(err?.code === 'SHEET_LOOKUP_FAILED'
        ? 'No se pudo consultar la hoja de salidas. Reintenta en unos segundos; la orden puede existir.'
        : 'Error al cargar la orden')
    } finally {
      setLoadingDetail(false)
    }
  }

  function toggleBox(code) {
    setSelectedBoxes(prev => {
      const next = new Set(prev)
      next.has(code) ? next.delete(code) : next.add(code)
      return next
    })
  }

  function selectAllBoxes() {
    const allCodes = new Set(orderBoxes.filter(getOrderBoxCode).map(getOrderBoxKey))
    setSelectedBoxes(allCodes)
  }

  function clearSelectedBoxes() {
    setSelectedBoxes(new Set())
  }

  function handleScanKeyDown(e) {
    if (e.key !== 'Enter') return
    const code = scanInput.trim().toUpperCase()
    if (!code) return
    if (manualCajas.find(c => c.box_code === code)) { setScanInput(''); return }
    const normalized = normalizeCodeFast(code)
    const gsItem = invMap?.[normalized]
    setManualCajas(prev => [...prev, {
      box_code: code,
      box_type: gsItem?.boxType || null,
      ubicacion: gsItem?.cellNo || null,
      medidas: gsItem?.measures || null,
      producto: gsItem?.productName || null,
      cantidad_disponible: gsItem?.availableAmount != null ? parseFloat(gsItem.availableAmount) : null,
    }])
    setScanInput('')
  }

  function removeManualCaja(code) {
    setManualCajas(prev => prev.filter(c => c.box_code !== code))
  }

  function buildCajasPayload() {
    if (tab === 'con_orden') {
      return orderBoxes
        .filter(b => selectedBoxes.has(getOrderBoxKey(b)) && getOrderBoxCode(b))
        .map(b => {
          const normalized = normalizeCodeFast(b.customizeCode || '')
          const normalizedBoxType = normalizeCodeFast(b.boxType || '')
          const gsItem = invMap?.[normalized] || invMap?.[normalizedBoxType]
          return {
            box_code: getOrderBoxCode(b),
            box_type: b.boxType || null,
            ubicacion: gsItem?.cellNo || null,
            medidas: gsItem?.measures || null,
            producto: gsItem?.productName || null,
            cantidad_disponible: gsItem?.availableAmount != null ? parseFloat(gsItem.availableAmount) : null,
          }
        })
    }
    return manualCajas
  }

  function buildCreateBody(force = false) {
    const cajas = buildCajasPayload()
    return {
      outbound_order_no: tab === 'con_orden' ? obc.trim().toUpperCase() : undefined,
      customer_code: tab === 'con_orden' ? outboundDetail?.customerCode || undefined : undefined,
      receiver_name: tab === 'con_orden' ? outboundDetail?.receiverName || undefined : undefined,
      logistics_track_no: tab === 'con_orden' ? outboundDetail?.logisticsTrackNo || outboundDetail?.trackingNo || undefined : undefined,
      third_order_no: tab === 'con_orden' ? outboundDetail?.thirdOrderNo || undefined : undefined,
      logistics_channel: tab === 'con_orden' ? outboundDetail?.logisticsChannel || undefined : undefined,
      outbound_delivery_at: tab === 'con_orden' ? outboundDetail?.outboundTime || outboundDetail?.expectedTime || undefined : undefined,
      asignado_a: asignadoA || undefined,
      notas: notas || undefined,
      cajas,
      force,
    }
  }

  async function handleSubmit(force = false) {
    setError('')
    if (!force) setDuplicateWarning(null)
    if (!asignadoA) { setError(t('rastreo.nuevaOrden.responsableRequired')); return }
    const cajas = buildCajasPayload()
    if (!cajas.length) { setError('Selecciona al menos una caja'); return }
    setSubmitting(true)
    try {
      const body = buildCreateBody(force)
      const res = await createRastreoOrden(body)
      onCreated?.(res.data?.folio)
      reset()
      onClose()
    } catch (err) {
      if (err?.response?.status === 409 && err?.response?.data?.code === 'RASTREO_DUPLICADO') {
        setDuplicateWarning(err.response.data)
        return
      }
      setError(err?.response?.data?.error || 'Error al crear la orden')
    } finally {
      setSubmitting(false)
    }
  }

  const canSubmit = Boolean(asignadoA) && (
    tab === 'con_orden'
      ? selectedBoxes.size > 0 && outboundDetail
      : manualCajas.length > 0
  )

  const TABS = [
    { key: 'con_orden', label: t('rastreo.nuevaOrden.tabConOrden'), icon: FileSearch },
    { key: 'sin_orden', label: t('rastreo.nuevaOrden.tabSinOrden'), icon: ScanBarcode },
  ]

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { reset(); onClose() }}
      title={t('rastreo.nuevaOrden.title')}
      icon={Crosshair}
      size="lg"
      footer={
        <div className="flex items-center justify-between w-full gap-3">
          {error && <p className="text-xs text-red-600 flex-1">{error}</p>}
          <div className="flex gap-2 ml-auto">
            <button onClick={() => { reset(); onClose() }} className="btn btn-secondary">{t('common.cancel')}</button>
            <button
              onClick={() => handleSubmit(false)}
              disabled={!canSubmit || submitting}
              className="btn btn-primary flex items-center gap-2"
            >
              {submitting && <Loader2 size={14} className="animate-spin" />}
              {t('rastreo.nuevaOrden.create')}
            </button>
          </div>
        </div>
      }
    >
      {/* Tab bar */}
      <div className="flex border-b border-warm-200 mb-4 -mx-1">
        {TABS.map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors
              ${tab === t.key
                ? 'border-primary-500 text-primary-700'
                : 'border-transparent text-warm-400 hover:text-warm-700'}`}
          >
            <t.icon size={14} />
            {t.label}
          </button>
        ))}
      </div>

      <div className="space-y-4">
        {duplicateWarning && (
          <div className="fixed inset-0 z-[90] flex items-center justify-center bg-warm-900/35 px-4 backdrop-blur-sm">
            <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-warning-200/80">
              <div className="flex items-start gap-3 border-b border-warm-100 px-5 py-4">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-warning-100 text-warning-700">
                  <AlertTriangle size={18} />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-bold text-warm-900">{t('rastreo.nuevaOrden.duplicateTitle')}</h3>
                  <p className="mt-1 text-xs text-warm-500">
                    {t('rastreo.nuevaOrden.duplicateBody')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDuplicateWarning(null)}
                  className="rounded-lg p-1.5 text-warm-400 transition-colors hover:bg-warm-100 hover:text-warm-700"
                >
                  <X size={15} />
                </button>
              </div>

              <div className="max-h-[320px] overflow-y-auto px-5 py-4 space-y-2">
                {(duplicateWarning.duplicates || []).map((item, index) => (
                  <div key={`${item.type}-${item.folio}-${item.box_code || index}`} className="rounded-xl border border-warm-200 bg-warm-50 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        item.type === 'orden' ? 'bg-primary-100 text-primary-700' : 'bg-warning-100 text-warning-700'
                      }`}>
                        {item.type === 'orden' ? t('rastreo.nuevaOrden.duplicateOrder') : t('rastreo.nuevaOrden.duplicateBox')}
                      </span>
                      <span className="font-mono text-xs font-bold text-warm-800">{item.folio || '—'}</span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-warm-600">
                      <span>{t('rastreo.nuevaOrden.duplicateObc')}: <b className="font-mono text-warm-800">{item.outbound_order_no || '—'}</b></span>
                      <span>{t('rastreo.nuevaOrden.duplicateCaja')}: <b className="font-mono text-warm-800">{item.box_code || '—'}</b></span>
                      <span>{t('rastreo.nuevaOrden.duplicateFecha')}: <b className="text-warm-800">{formatDuplicateDate(item.created_at)}</b></span>
                      <span>{t('rastreo.nuevaOrden.duplicateResponsable')}: <b className="text-warm-800">{item.asignado_nombre || '—'}</b></span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-warm-100 px-5 py-4">
                <button type="button" className="btn btn-secondary" onClick={() => setDuplicateWarning(null)}>
                  {t('rastreo.nuevaOrden.reviewDuplicate')}
                </button>
                <button
                  type="button"
                  className="btn btn-primary flex items-center gap-2"
                  disabled={submitting}
                  onClick={() => handleSubmit(true)}
                >
                  {submitting && <Loader2 size={14} className="animate-spin" />}
                  {t('rastreo.nuevaOrden.forceCreate')}
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'con_orden' && (
          <>
            <div>
                <label className="block text-xs font-semibold text-warm-600 mb-1.5 flex items-center gap-1.5">
                  <Truck size={12} className="text-warm-400" />
                {t('rastreo.nuevaOrden.obcLabel')}
              </label>
              <div className="flex overflow-hidden rounded-full border border-warm-200 bg-white shadow-sm focus-within:border-primary-400 focus-within:ring-2 focus-within:ring-primary-100">
                <input
                  className="min-w-0 flex-1 border-0 bg-transparent px-4 py-2.5 text-sm text-warm-700 outline-none placeholder-warm-300"
                  placeholder={t('rastreo.nuevaOrden.obcPlaceholder')}
                  value={obc}
                  onChange={e => setObc(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleLoadObc()}
                />
                <button
                  onClick={handleLoadObc}
                  disabled={loadingDetail || !obc.trim()}
                  className="flex items-center gap-1.5 border-l border-warm-200 bg-warm-100 px-4 py-2.5 text-sm font-semibold text-warm-700 transition-colors hover:bg-warm-200 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {loadingDetail ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
                  {t('rastreo.nuevaOrden.load')}
                </button>
              </div>
            </div>

            {outboundDetail && (
              <div className="rounded-xl border border-warm-200 overflow-hidden">
                <div className="bg-warm-50 px-3 py-2.5 border-b border-warm-100 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Package size={13} className="text-warm-400" />
                    <span className="text-xs font-semibold text-warm-700">
                      {outboundBoxTotal} {t('rastreo.nuevaOrden.cajas')}
                      {outboundDetail.customerCode && ` — ${outboundDetail.customerCode}`}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-primary-600 font-semibold">{selectedBoxes.size} {t('rastreo.nuevaOrden.seleccionadas')}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          const visibleCodes = new Set(visibleBoxes.filter(getOrderBoxCode).map(getOrderBoxKey))
                          setSelectedBoxes(prev => {
                            const next = new Set(prev)
                            visibleCodes.forEach(c => next.add(c))
                            return next
                          })
                        }}
                        className="text-[11px] font-semibold text-primary-600 hover:text-primary-700"
                      >
                        {t('rastreo.nuevaOrden.marcarVisibles')}
                      </button>
                      <span className="text-warm-300">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          const visibleCodes = new Set(visibleBoxes.filter(getOrderBoxCode).map(getOrderBoxKey))
                          setSelectedBoxes(prev => {
                            const next = new Set(prev)
                            visibleCodes.forEach(c => next.delete(c))
                            return next
                          })
                        }}
                        className="text-[11px] font-semibold text-warm-500 hover:text-warm-700"
                      >
                        {t('rastreo.nuevaOrden.desmarcarVisibles')}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Search within boxes */}
                <div className="flex items-center gap-1.5 bg-white border-b border-warm-100 px-3 h-8 focus-within:border-primary-300">
                  <Search size={11} className="text-warm-400 shrink-0" />
                  <input
                    className="flex-1 text-xs outline-none bg-transparent text-warm-700 placeholder-warm-300"
                    placeholder={t('rastreo.nuevaOrden.searchBoxes')}
                    value={boxSearch}
                    onChange={e => setBoxSearch(e.target.value)}
                  />
                  {boxSearch && (
                    <button onClick={() => setBoxSearch('')}>
                      <X size={10} className="text-warm-400 hover:text-warm-600" />
                    </button>
                  )}
                </div>

                <div className="max-h-[200px] overflow-y-auto divide-y divide-warm-100">
                  {visibleBoxes.length === 0 ? (
                    <div className="py-4 text-center text-xs text-warm-400">{t('rastreo.nuevaOrden.noBoxResults')}</div>
                  ) : visibleBoxes.map((b, i) => {
                    const boxKey = getOrderBoxKey(b)
                    const boxCode = getOrderBoxCode(b)
                    const gsItem = invMap?.[normalizeCodeFast(b.customizeCode || '')] || invMap?.[normalizeCodeFast(b.boxType || '')]
                    return (
                      <button
                        key={boxKey}
                        onClick={() => toggleBox(boxKey)}
                        disabled={!boxCode}
                        className="grid w-full grid-cols-[18px_minmax(0,1fr)_minmax(96px,140px)_minmax(70px,92px)] items-center gap-3 px-3 py-2.5 text-left hover:bg-warm-50 transition-colors"
                      >
                        {selectedBoxes.has(boxKey)
                          ? <CheckSquare size={15} className="text-primary-600 flex-shrink-0" />
                          : <Square size={15} className="text-warm-300 flex-shrink-0" />}
                        <span className="min-w-0 truncate font-mono text-xs text-warm-700">{boxCode || '—'}</span>
                        <span className="min-w-0 truncate text-center font-mono text-[10px] text-warm-500">
                          {b.boxType && b.boxType !== boxCode ? b.boxType : '—'}
                        </span>
                        <span className="min-w-0 truncate text-right font-mono text-xs text-warm-400">
                          {gsItem?.cellNo || '—'}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'sin_orden' && (
          <>
            <div>
              <label className="block text-xs font-semibold text-warm-600 mb-1.5 flex items-center gap-1.5">
                <ScanBarcode size={12} className="text-warm-400" />
                {t('rastreo.nuevaOrden.scanBoxLabel')}
              </label>
              <div className="relative">
                <ScanBarcode size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-warm-400" />
                <input
                  ref={scanRef}
                  className="input pl-9"
                  placeholder={t('rastreo.nuevaOrden.scanBoxPlaceholder')}
                  value={scanInput}
                  onChange={e => setScanInput(e.target.value)}
                  onKeyDown={handleScanKeyDown}
                  autoFocus
                />
              </div>
              {loadingInv && (
                <p className="mt-1.5 text-xs text-warm-400 flex items-center gap-1.5">
                  <Loader2 size={11} className="animate-spin" />
                  {t('rastreo.nuevaOrden.loadingInventory')}
                </p>
              )}
            </div>

            {manualCajas.length > 0 && (
              <div className="rounded-xl border border-warm-200 overflow-hidden">
                <div className="bg-warm-50 px-3 py-2.5 border-b border-warm-100 flex items-center gap-2">
                  <Package size={13} className="text-warm-400" />
                  <span className="text-xs font-semibold text-warm-700">{manualCajas.length} {t('rastreo.nuevaOrden.manualAdded')}</span>
                </div>
                <div className="max-h-[200px] overflow-y-auto divide-y divide-warm-100">
                  {manualCajas.map(c => (
                    <div key={c.box_code} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="font-mono text-xs text-warm-700 flex-1">{c.box_code}</span>
                      {c.ubicacion && <span className="text-xs text-warm-400">{c.ubicacion}</span>}
                      {c.producto && <span className="text-xs text-warm-400 truncate max-w-[120px]">{c.producto}</span>}
                      <button
                        onClick={() => removeManualCaja(c.box_code)}
                        className="p-1 rounded-lg hover:bg-warm-100 text-warm-300 hover:text-warm-600 transition-colors"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* Common fields */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-warm-600 mb-1.5 flex items-center gap-1.5">
              <User size={12} className="text-warm-400" />
              {t('rastreo.nuevaOrden.assignTo')}
            </label>
            <select className="input" value={asignadoA} onChange={e => setAsignadoA(e.target.value)}>
              <option value="" disabled>{t('rastreo.nuevaOrden.assignToPlaceholder')}</option>
              {usuarios.map(u => (
                <option key={u.id} value={u.id}>{u.nombre_completo}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-warm-600 mb-1.5 flex items-center gap-1.5">
              <FileText size={12} className="text-warm-400" />
              {t('rastreo.nuevaOrden.initialNotes')}
            </label>
            <input
              className="input"
              placeholder={t('common.optional')}
              value={notas}
              onChange={e => setNotas(e.target.value)}
            />
          </div>
        </div>
      </div>
    </Modal>
  )
}
