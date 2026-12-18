import { memo, useState, useRef, useCallback, useEffect, useMemo } from 'react'
import EtiquetadoChip from '../../ValorAnadido/components/EtiquetadoChip'
import { useEtiquetadoStatus } from '../../ValorAnadido/hooks/useEtiquetadoStatus'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient, useIsMutating } from '@tanstack/react-query'
import {
  ScanLine, Loader2, X, Check, CheckCircle2, XCircle, AlertCircle,
  Layers, MapPin, Trash2, Radio, Clock3, Search, MoveRight, Tag, Barcode,
  PanelRightClose, PanelRightOpen, PartyPopper, ExternalLink, Plus, Copy, WifiOff, ChevronRight,
} from 'lucide-react'
import ScanInputBar from '../../Shared/Wms/ScanInputBar'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { SCAN_PULSE_MS } from '../../../core/constants/queryConfig'
import { createPulseTracker, fetchWithPulseBaseline } from '../../../core/services/pulseTracker'
import { usePulseSync } from '../../../core/hooks/usePulseSync'
import { keepOnScreenWhenOffline } from '../../../core/services/offlineQueryGuard'
import Modal from '../../../core/components/common/Modal'
import LoadingSpinner from '../../../core/components/common/LoadingSpinner'
import { useToastStore } from '../../../core/stores/toastStore'
import { useAuthStore } from '../../../core/stores/authStore'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { fmtDateTime, toDateKey } from '../../../core/utils/dateFormat'
import { generateCodeVariations, normalizeCodeFast, normalizeScanCode } from '../../Shared/Wms/normalizeCode'
import { extractBaseCode } from '../../Shared/Wms/extractBaseCode'
import { orderNeedsRelabel, newLabelBase } from '../../Shared/Wms/relabelUtils'
import { orderNeedsProductLabel, productSkuCandidates, matchesProductSku } from '../../Shared/Wms/productLabelUtils'
import {
  getFolio, getFolioScans, addFolioScan, deleteFolioScan,
  moveFolioScanTarima, setFolioScanSku, cerrarFolio, cancelarFolio, getOutboundList, removeDestinationOrder, addOrder, findOrderByBarcode,
  getFolioScansPulse,
} from '../services/despachoService'
import { getOutboundDetail } from '../../WmsHub/services/googleSheetsService'
import SurtidoValidacionModal from './SurtidoValidacionModal'
import OfflineBlockedModal from '../../../core/components/common/OfflineBlockedModal'
import { isOfflineFolioId, pendingFolioScansFromQueue, queuedDestinoBoxCounts } from '../utils/offlineFolio'
import { useOfflineFolioGuard } from '../hooks/useOfflineFolioGuard'

function genTarimaRef(num) {
  return 'T' + String(num).padStart(2, '0')
}

function normalizeTarimaRef(value) {
  const raw = String(value || '').trim().toUpperCase()
  if (!raw) return ''
  if (/^\d+$/.test(raw)) return genTarimaRef(Number(raw))
  if (/^T\d+$/.test(raw)) return 'T' + raw.slice(1).padStart(2, '0')
  return raw
}

function getTarimaNum(tarimaRef) {
  const match = String(tarimaRef || '').match(/^T(\d+)$/i)
  return match ? Number(match[1]) : null
}

function isOrderComplete(order, validatedCount) {
  const expected = Number(order.bultos_esperados ?? order.bultos ?? 0)
  return expected > 0 && validatedCount >= expected
}

function isOrderPending(order, validatedCount) {
  const expected = Number(order.bultos_esperados ?? order.bultos ?? 0)
  return validatedCount < (expected || 1)
}

function buildScanCodeVariants(rawCode) {
  const normalized = normalizeScanCode(rawCode)
  if (!normalized) return []
  return generateCodeVariations(normalized, false)
}

function hasCodeVariant(codeSet, variants) {
  return variants.some((variant) => codeSet.has(variant))
}

function findFirstVariantMatch(variantMap, variants) {
  for (const variant of variants) {
    const match = variantMap.get(variant)
    if (match) return match
  }
  return null
}

function normalizeBaseCode(rawCode) {
  const normalized = normalizeCodeFast(extractBaseCode(rawCode) || rawCode)
  return normalized || ''
}

function parseOrderMeta(order) {
  if (!order?.notas || typeof order.notas !== 'string') return {}
  try {
    const parsed = JSON.parse(order.notas)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function getDestinoName(order) {
  return String(order?.receiverName || order?.customerName || order?.cliente || order?.logisticsChannel || order?.destinatario || '').trim()
}

function getOrderDateKey(order) {
  const raw = order?.outboundTime || order?.expectedTime || order?.orderCreateTime || order?.outbound_date || ''
  if (!raw) return ''
  const str = String(raw).trim()
  const isoLike = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (isoLike) return `${isoLike[1]}-${String(isoLike[2]).padStart(2, '0')}-${String(isoLike[3]).padStart(2, '0')}`

  const slashDate = str.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})/)
  if (slashDate) {
    const first = Number(slashDate[1])
    const second = Number(slashDate[2])
    // first > 12 → D/M/Y unambiguous. second > 12 → M/D/Y unambiguous. Both ≤ 12 → D/M/Y (WMS/MX default).
    let day, month
    if (first > 12)       { day = first; month = second }
    else if (second > 12) { month = first; day = second }
    else {
      const dmyKey = `${slashDate[3]}-${String(second).padStart(2, '0')}-${String(first).padStart(2, '0')}`
      const mdyKey = `${slashDate[3]}-${String(first).padStart(2, '0')}-${String(second).padStart(2, '0')}`
      const dmyMs = new Date(dmyKey + 'T12:00:00').getTime()
      const mdyMs = new Date(mdyKey + 'T12:00:00').getTime()
      if (!isNaN(dmyMs) && !isNaN(mdyMs)) {
        const now = Date.now()
        return Math.abs(mdyMs - now) < Math.abs(dmyMs - now) ? mdyKey : dmyKey
      }
      return !isNaN(dmyMs) ? dmyKey : mdyKey
    }
    return `${slashDate[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  }

  try {
    const k = toDateKey(str)
    return (k && k !== '—') ? k : ''
  } catch { return '' }
}

function CopyMetaPill({ label, value, tone = 'primary' }) {
  const [copied, setCopied] = useState(false)

  if (!value) return null

  const handleCopy = async (event) => {
    event.stopPropagation()
    try {
      await navigator.clipboard.writeText(String(value))
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } catch {}
  }

  const toneClass = tone === 'warm'
    ? 'bg-warm-100 text-warm-600 border-warm-200 hover:border-warm-300'
    : 'bg-primary-50 text-primary-600 border-primary-100 hover:border-primary-200'

  return (
    <span className={`group inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-mono whitespace-nowrap ${toneClass}`}>
      {label ? <span className="shrink-0 font-semibold not-italic">{label}</span> : null}
      <span className="min-w-0 truncate">{value}</span>
      <button
        type="button"
        onClick={handleCopy}
        className="shrink-0 rounded p-0.5 text-current opacity-0 transition-opacity hover:bg-white/70 group-hover:opacity-100"
        title="Copiar"
      >
        {copied ? <Check className="h-3 w-3 text-success-500" /> : <Copy className="h-3 w-3" />}
      </button>
    </span>
  )
}

const OrderSearchBox = memo(function OrderSearchBox({ onSearchChange, placeholder }) {
  const [value, setValue] = useState('')
  const timerRef = useRef(null)

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
  }, [])

  const commit = useCallback((nextValue, delay = 120) => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => onSearchChange(nextValue), delay)
  }, [onSearchChange])

  const update = (nextValue) => {
    setValue(nextValue)
    commit(nextValue)
  }

  const clear = () => {
    setValue('')
    commit('', 0)
  }

  return (
    <div className="flex items-center gap-2 rounded-2xl border border-primary-100/80 bg-gradient-to-r from-white via-primary-50/55 to-white px-3 h-9 shadow-[0_8px_18px_-14px_rgba(37,99,235,0.45)] focus-within:border-primary-300 focus-within:ring-1 focus-within:ring-primary-100 mb-2.5 transition-all">
      <div className="flex h-6 w-6 items-center justify-center rounded-full bg-primary-100/80 shrink-0">
        <Search className="w-3 h-3 text-primary-500" />
      </div>
      <input
        value={value}
        onChange={e => update(e.target.value)}
        placeholder={placeholder}
        className="flex-1 min-w-0 bg-transparent text-[13px] text-warm-700 outline-none placeholder:text-warm-400 focus-visible:outline-none"
      />
      {value && (
        <button type="button" onClick={clear} className="text-warm-400 hover:text-warm-600 shrink-0">
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  )
})

export default function ValidarPorDestino({ folioId }) {
  const navigate = useNavigate()
  const { addToast } = useToastStore()
  const { t } = useI18nStore()
  const { canWrite } = useAuthStore()
  const canUpdate = useAuthStore(s => {
    const lvl = s.getPermissionLevel('despacho.folios')
    return lvl === 'actualizar' || lvl === 'eliminar'
  })
  const qc = useQueryClient()

  const scanRef = useRef(null)
  const scanRefMobile = useRef(null)
  const pendingOnlineRef = useRef(new Set())

  // Phones/PDAs use the pinned bottom bar, desktop the one inside the header.
  // Only one of the two inputs is visible at a time, so focus has to follow the
  // active breakpoint or the scanner gun types into a hidden field.
  const [isCompact, setIsCompact] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches
  )
  const [isWide, setIsWide] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1280px)').matches
  )

  const focusScan = useCallback(() => {
    const ref = isCompact ? scanRefMobile : scanRef
    ref.current?.focus()
  }, [isCompact])

  // Resizing across a breakpoint swaps which scan field is rendered. Without this
  // the caret stayed in the field that just got hidden and scans went nowhere.
  useEffect(() => {
    const compactMq = window.matchMedia('(max-width: 639px)')
    const wideMq = window.matchMedia('(min-width: 1280px)')
    const onCompact = (e) => setIsCompact(e.matches)
    const onWide = (e) => setIsWide(e.matches)
    compactMq.addEventListener('change', onCompact)
    wideMq.addEventListener('change', onWide)
    return () => {
      compactMq.removeEventListener('change', onCompact)
      wideMq.removeEventListener('change', onWide)
    }
  }, [])

  const [mobilePanelOpen, setMobilePanelOpen] = useState(false)

  // The orders bottom sheet only exists below xl; widening past it must hand the
  // panel back to the side column instead of leaving an orphan overlay state.
  useEffect(() => {
    if (isWide && mobilePanelOpen) {
      setMobilePanelOpen(false)
      setShowPanel(true)
    }
  }, [isWide, mobilePanelOpen])
  const [currentTarimaNum, setCurrentTarimaNum] = useState(1)
  const [errorModal, setErrorModal] = useState(null)
  const [showConfirmCancel, setShowConfirmCancel] = useState(false)
  const [showConfirmCerrar, setShowConfirmCerrar] = useState(false)
  const [folioCerradoNum, setFolioCerradoNum] = useState(null)
  const [folioCanceladoNum, setFolioCanceladoNum] = useState(null)
  const [showPanel, setShowPanel] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [surtidoObc, setSurtidoObc] = useState(null)
  const [statusFilter, setStatusFilter] = useState('all')
  const [forceModal, setForceModal] = useState({ open: false, code: '', orderNo: '' })
  // Two-scan relabel flow: set when the first scan matched an order that still needs
  // relabeling and did NOT come in on the new-label field itself. The next scan into
  // the same input is then treated as the second scan instead of a fresh box.
  const [pendingRelabel, setPendingRelabel] = useState(null)
  // Product/SKU gate: set on the first scan matched to an order that needs an
  // internal product-label change and hasn't had its SKU validated yet by any prior
  // scan. The next scan into the same input must then be the SKU code itself.
  const [pendingSku, setPendingSku] = useState(null)
  const [overLimitModal, setOverLimitModal] = useState({ open: false, payload: null, scanned: 0, expected: 0 })
  const [moveModal, setMoveModal] = useState({ open: false, scan: null, target: '' })
  const [removeOrderModal, setRemoveOrderModal] = useState({ open: false, order: null })
  // Seeded from the persisted queue so scans made offline survive a reload
  const [pendingOfflineScans, setPendingOfflineScans] = useState(
    () => pendingFolioScansFromQueue(useOfflineStore.getState().moduleQueue, folioId)
  )
  const [orderDetailsByNo, setOrderDetailsByNo] = useState({})
  const [showAddOrder, setShowAddOrder] = useState(false)
  const [lookupLoading, setLookupLoading] = useState(false)
  const [lookupResult, setLookupResult] = useState(null)
  const [addForm, setAddForm] = useState({ outbound_order_no: '', destinatario: '', bultos: '', bultos_esperados: null, outbound_date: null })
  const networkOffline = useOfflineStore((s) => s.status === 'offline')
  const connectionDown = useOfflineStore((s) => s.status === 'offline' || s.quality === 'degraded')
  // A folio created offline has no server id yet: its scans always queue
  const isTempFolio = isOfflineFolioId(folioId)
  const isOffline = networkOffline || isTempFolio
  // Baseline of the scan list on screen: see core/services/pulseTracker.js
  const scansTracker = useMemo(() => createPulseTracker(), [folioId])
  const detailsFetchingRef = useRef(new Set())
  const lookupRef = useRef(null)
  const pendingOrderNoRef = useRef(null)

  const { data: folioData, isLoading: loadingFolio, isError: folioFailed, refetch: refetchFolio } = useQuery({
    queryKey: ['despacho-folio', folioId],
    queryFn: ({ queryKey }) => keepOnScreenWhenOffline(qc, queryKey, () => useOfflineStore.getState().status === 'offline', () => getFolio(folioId)),
    enabled: !!folioId,
    staleTime: 30_000,
    // Offline the service answers from the snapshot. Server errors retry up to 3 times; a request that
    // timed out or never got an answer (server busy right after a big download) retries twice.
    networkMode: 'always',
    retry: (count, err) => (err?.response ? err.response.status >= 500 && count < 3 : count < 2),
  })

  // A background poll landing while a scan is being submitted can overwrite the
  // optimistic entry added in doAddScan's onMutate with a server snapshot that
  // doesn't include it yet, making a just-scanned code appear to vanish. Pause
  // polling while a scan for this folio is in flight; onMutate's cancelQueries
  // already handles a poll that was in flight when the mutation started.
  const addScanPendingCount = useIsMutating({ mutationKey: ['despacho-add-scan', folioId] })

  const { data: scansData, isLoading: loadingScans } = useQuery({
    queryKey: ['despacho-folio-scans', folioId],
    queryFn: ({ queryKey }) => keepOnScreenWhenOffline(qc, queryKey, () => useOfflineStore.getState().status === 'offline', () => fetchWithPulseBaseline({
      tracker: scansTracker,
      fetchPulse: () => getFolioScansPulse(folioId),
      canProbe: () => !isTempFolio && useOfflineStore.getState().status !== 'offline',
      fetchData: () => getFolioScans(folioId),
    })),
    enabled: !!folioId,
    networkMode: 'always',
    // api.js already retries a 503 once; stacking 3 more retries per poll floods an
    // overloaded backend. Retry only other server errors, and only once.
    retry: (count, err) => !!err?.response && err.response.status !== 503 && count < 1,
    staleTime: 10_000,
  })

  // Scans by other operators: ask a few-byte probe and download the whole scan list only
  // when it changed (it used to be re-downloaded every 30 s per device). Skipped while a
  // scan of this folio is in flight (same reason polling paused: a snapshot landing now
  // would overwrite the optimistic entry) and while the device/backend is unreachable.
  usePulseSync({
    queryKey: ['despacho-folio-scans-pulse', folioId],
    fetchPulse: () => getFolioScansPulse(folioId),
    enabled: !!folioId && !isTempFolio && !connectionDown,
    intervalMs: SCAN_PULSE_MS.DESPACHO,
    onPulse: (pulse) => {
      if (addScanPendingCount > 0) return
      if (scansTracker.shouldRefetch(pulse)) qc.invalidateQueries({ queryKey: ['despacho-folio-scans', folioId] })
    },
    onBroken: () => {
      if (addScanPendingCount === 0) qc.invalidateQueries({ queryKey: ['despacho-folio-scans', folioId] })
    },
  })

  const folio = folioData?.folio
  const orders = folioData?.orders ?? []
  const scans = scansData?.scans ?? []

  const { data: outboundCacheData } = useQuery({
    queryKey: ['despacho-outbound-list'],
    queryFn: getOutboundList,
    enabled: false,
    staleTime: 60_000,
  })

  const isActive = folio && ['borrador', 'en_proceso'].includes(folio.estado)
  const editable = !!isActive && canWrite('despacho.folios')
  const currentTarimaRef = genTarimaRef(currentTarimaNum)

  // focusScan is rebuilt when the compact breakpoint flips, so this also re-aims
  // the caret at whichever scan field is now on screen after a resize.
  useEffect(() => {
    if (!editable) return
    const timer = setTimeout(() => focusScan(), 100)
    return () => clearTimeout(timer)
  }, [editable, folioId, focusScan])

  useEffect(() => {
    if (currentTarimaNum !== 1 || scans.length === 0) return
    const latestScan = scans[scans.length - 1]
    const latestTarimaNum = getTarimaNum(latestScan?.tarima_ref)
    if (latestTarimaNum && latestTarimaNum > 1) setCurrentTarimaNum(latestTarimaNum)
  }, [currentTarimaNum, scans])

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['despacho-folio', folioId] })
    qc.invalidateQueries({ queryKey: ['despacho-folio-scans', folioId] })
    qc.invalidateQueries({ queryKey: ['despacho-folios'] })
    qc.invalidateQueries({ queryKey: ['despacho-ordenes-dispatch'] })
  }

  const outboundRecords = outboundCacheData?.data?.records ?? []

  useEffect(() => {
    let cancelled = false
    const orderNos = orders.map(order => order.outbound_order_no).filter(Boolean)
    orderNos.forEach((orderNo) => {
      if (orderDetailsByNo[orderNo] !== undefined) return
      if (detailsFetchingRef.current.has(orderNo)) return
      detailsFetchingRef.current.add(orderNo)
      getOutboundDetail(orderNo)
        .then((detail) => {
          if (cancelled) return
          setOrderDetailsByNo(prev => ({
            ...prev,
            [orderNo]: detail?.data ?? null,
          }))
        })
        .catch(() => {
          if (cancelled) return
          setOrderDetailsByNo(prev => ({
            ...prev,
            [orderNo]: null,
          }))
        })
        .finally(() => {
          detailsFetchingRef.current.delete(orderNo)
        })
    })
    return () => { cancelled = true }
  }, [orders, orderDetailsByNo])

  const vaStatus = useEtiquetadoStatus(useMemo(() => orders.map(o => o.outbound_order_no), [orders]))
  const orderMetaByNo = useMemo(() => {
    const cachedByOrder = new Map(outboundRecords.map(record => [record.outboundOrderNo, record]))
    const map = new Map()
    orders.forEach((order) => {
      const savedMeta = parseOrderMeta(order)
      const cached = orderDetailsByNo[order.outbound_order_no] || cachedByOrder.get(order.outbound_order_no) || {}
      map.set(order.outbound_order_no, {
        outbound_order_no: order.outbound_order_no,
        logisticsTrackNo: savedMeta.logisticsTrackNo || cached.logisticsTrackNo || null,
        thirdOrderNo: savedMeta.thirdOrderNo || cached.thirdOrderNo || null,
        fbaShipmentId: savedMeta.fbaShipmentId || cached.fbaShipmentId || null,
        remark: savedMeta.remark || cached.remark || null,
        logisticsChannel: savedMeta.logisticsChannel || cached.logisticsChannel || null,
        destino: savedMeta.destino || getDestinoName(cached) || order.destinatario || folio?.destino || '',
        outboundDate: savedMeta.outbound_date || getOrderDateKey(cached),
        outboundBoxCount: savedMeta.outboundBoxCount || cached.outboundBoxCount || null,
        allCustomizeCodes: Array.isArray(savedMeta.allCustomizeCodes)
          ? savedMeta.allCustomizeCodes
          : Array.isArray(cached.allCustomizeCodes)
            ? cached.allCustomizeCodes
            : [],
      })
    })
    return map
  }, [orders, outboundRecords, orderDetailsByNo, folio?.destino])

  // Boxes still waiting in the offline queue. Read from the live queue (it shrinks as it
  // syncs) so they count on the order cards and KPIs now, without doubling up later with
  // the server's own scan rows.
  const moduleQueue = useOfflineStore((s) => s.moduleQueue)
  const queuedBoxesByOrderNo = useMemo(() => queuedDestinoBoxCounts(moduleQueue, folioId), [moduleQueue, folioId])
  const queuedBoxesTotal = useMemo(
    () => pendingFolioScansFromQueue(moduleQueue, folioId).length,
    [moduleQueue, folioId]
  )

  const validatedCountByOrderNo = useMemo(() => {
    const counts = scans.reduce((acc, scan) => {
      if (scan.es_sku) return acc // reference record for a box already counted, not a box of its own
      const orderNo = scan.matched_order_no || orders.find(order => order.id === scan.folio_order_id)?.outbound_order_no
      if (!orderNo) return acc
      acc[orderNo] = (acc[orderNo] || 0) + 1
      return acc
    }, {})
    for (const [orderNo, queued] of Object.entries(queuedBoxesByOrderNo)) {
      counts[orderNo] = (counts[orderNo] || 0) + queued
    }
    return counts
  }, [orders, scans, queuedBoxesByOrderNo])

  // Once queued boxes reach the server the folio changed: refetch instead of waiting for staleTime.
  const prevQueuedBoxesTotal = useRef(queuedBoxesTotal)
  useEffect(() => {
    if (queuedBoxesTotal < prevQueuedBoxesTotal.current) {
      qc.invalidateQueries({ queryKey: ['despacho-folio', folioId] })
      qc.invalidateQueries({ queryKey: ['despacho-folio-scans', folioId] })
    }
    prevQueuedBoxesTotal.current = queuedBoxesTotal
  }, [queuedBoxesTotal, qc, folioId])

  const getOrderExpectedCount = useCallback((order) => {
    const meta = orderMetaByNo.get(order.outbound_order_no) || {}
    const validated = validatedCountByOrderNo[order.outbound_order_no] || 0
    return Math.max(
      Number(order.bultos_esperados ?? meta.outboundBoxCount ?? order.bultos ?? 0),
      validated
    )
  }, [orderMetaByNo, validatedCountByOrderNo])

  // Each entry carries { orderNo, field } — field is which WMS column the match came
  // from (outbound_order_no / logisticsTrackNo / thirdOrderNo / customizeCode), needed
  // to tell a product-SKU match apart from every other match for the relabel gate
  // (the new-label check itself compares base codes, not field names).
  const orderCodeLookup = useMemo(() => {
    const variants = new Map()
    const bases = new Map()
    orders.forEach((order) => {
      const meta = orderMetaByNo.get(order.outbound_order_no) || {}
      const fieldSources = [
        ['outbound_order_no', order.outbound_order_no],
        ['logisticsTrackNo', meta.logisticsTrackNo],
        ['thirdOrderNo', meta.thirdOrderNo],
        ['fbaShipmentId', meta.fbaShipmentId],
        ...(Array.isArray(meta.allCustomizeCodes) ? meta.allCustomizeCodes.map(c => ['customizeCode', c]) : []),
        // Internal product/SKU label code extracted from the order remark — a valid
        // scan input for this order, distinct from any box code.
        ...(orderNeedsProductLabel(meta) ? productSkuCandidates(meta).map(c => ['productSku', c]) : []),
      ]
      fieldSources.forEach(([field, rawCode]) => {
        if (!rawCode) return
        const matchInfo = { orderNo: order.outbound_order_no, field }
        const normalized = normalizeCodeFast(rawCode)
        if (normalized) {
          generateCodeVariations(normalized, false).forEach((variant) => {
            if (!variants.has(variant)) variants.set(variant, matchInfo)
          })
        }

        const base = normalizeBaseCode(rawCode)
        if (base && !bases.has(base)) bases.set(base, matchInfo)
      })
    })
    return { variants, bases }
  }, [orders, orderMetaByNo])

  const externalCodeLookup = useMemo(() => {
    const folioOrderNos = new Set(orders.map(order => order.outbound_order_no))
    const variants = new Map()

    outboundRecords.forEach((record) => {
      if (!record?.outboundOrderNo || folioOrderNos.has(record.outboundOrderNo)) return
      const rawCodes = [
        record.outboundOrderNo,
        record.logisticsTrackNo,
        record.thirdOrderNo,
      ]
      rawCodes.filter(Boolean).forEach((rawCode) => {
        const normalized = normalizeCodeFast(rawCode)
        if (!normalized) return
        generateCodeVariations(normalized, false).forEach((variant) => {
          if (!variants.has(variant)) {
            variants.set(variant, {
              orderNo: record.outboundOrderNo,
              destino: getDestinoName(record),
              dateKey: getOrderDateKey(record),
            })
          }
        })
      })
    })

    return { variants }
  }, [orders, outboundRecords])

  // Duplicate index for the scan hot path. Rebuilding this per scan made every
  // shot on a large folio walk the whole scan list and regenerate its variants.
  const scannedCodeVariants = useMemo(() => {
    const set = new Set()
    const addCode = (rawCode) => {
      const normalized = normalizeCodeFast(rawCode)
      if (!normalized) return
      generateCodeVariations(normalized, false).forEach((variant) => set.add(variant))
    }
    scans.forEach((scan) => addCode(scan.codigo_caja))
    // Offline scans only live in local state until the queue drains — without
    // them the same box could be enqueued twice while disconnected.
    pendingOfflineScans.forEach((pending) => addCode(pending.code))
    return set
  }, [scans, pendingOfflineScans])

  // Relabel and SKU are separate scan records for the same physical box when both
  // apply — this cross-references them so either row can show both icons instead of
  // only the one it recorded itself.
  const relabelSkuLinks = useMemo(() => {
    const relabelKeys = new Set() // `${order}::${code}` for reetiquetado rows
    const skuByPrevio = new Map() // `${order}::${previo}` -> sku code
    scans.forEach(s => {
      if (!s.matched_order_no) return
      if (s.reetiquetado) relabelKeys.add(`${s.matched_order_no}::${s.codigo_caja}`)
      if (s.es_sku && s.codigo_caja_previo) skuByPrevio.set(`${s.matched_order_no}::${s.codigo_caja_previo}`, s.codigo_caja)
    })
    return { relabelKeys, skuByPrevio }
  }, [scans])

  const currentTarimaHasScans = useMemo(
    () => scans.some((scan) => (scan.tarima_ref || 'Sin tarima') === currentTarimaRef),
    [scans, currentTarimaRef]
  )

  const handleNextTarima = useCallback(() => {
    if (!currentTarimaHasScans) {
      addToast(t('desp.validar.destino.tarimaVacia'), 'warning')
      setTimeout(() => focusScan(), 60)
      return
    }

    const next = currentTarimaNum + 1
    setCurrentTarimaNum(next)
    addToast(`${t('desp.validar.destino.tarimaLista')} ${genTarimaRef(next)}`, 'success')
    setTimeout(() => focusScan(), 60)
  }, [addToast, currentTarimaHasScans, currentTarimaNum, t])

  const { mutate: doCerrar, isPending: cerrando } = useMutation({
    mutationFn: () => cerrarFolio(folioId),
    onSuccess: () => {
      invalidate()
      setShowConfirmCerrar(false)
      setFolioCerradoNum(folio?.folio_numero ?? folio?.folio ?? folioId)
    },
    onError: (err) => addToast(err?.response?.data?.error || 'Error cerrando folio', 'error'),
  })

  const { mutate: doCancelar, isPending: cancelando } = useMutation({
    mutationFn: () => cancelarFolio(folioId),
    onSuccess: () => {
      invalidate()
      setShowConfirmCancel(false)
      // A cancelled folio isn't editable anymore, but nothing before this navigated
      // away — the screen was left rendering the now-locked scan UI against data
      // that no longer matters, reading as "empty" once queries settle. Leave it the
      // same way cerrar does: an explicit terminal screen instead of a stale one.
      setFolioCanceladoNum(folio?.folio_numero ?? folio?.folio ?? folioId)
      addToast('Folio cancelado', 'success')
    },
    onError: (err) => addToast(err?.response?.data?.error || 'Error cancelando folio', 'error'),
  })

  const { mutate: doAddScan } = useMutation({
    mutationKey: ['despacho-add-scan', folioId],
    mutationFn: (body) => addFolioScan(folioId, body),
    // Network/5xx errors are transient (a slow or flaky warehouse-floor connection,
    // or the backend's connection pool briefly saturated) — worth a couple of
    // automatic retries before giving up. A real rejection (dup, bad order) never
    // succeeds on retry, so it's excluded.
    retry: (failureCount, error) => {
      const status = error?.response?.status
      if (failureCount >= 2) return false
      return !status || status >= 500
    },
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 4000),
    onMutate: async (body) => {
      const queryKey = ['despacho-folio-scans', folioId]
      await qc.cancelQueries({ queryKey })
      const optimisticId = `optimistic-${Date.now()}-${body?.codigo_caja || 'scan'}`
      const optimisticScan = {
        id: optimisticId,
        codigo_caja: body?.codigo_caja,
        tarima_ref: body?.tarima_ref || null,
        matched_order_no: body?.matched_order_no || null,
        validated_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        validated_by_nombre: 'Pendiente',
        __optimistic: true,
      }

      qc.setQueryData(queryKey, (old) => {
        const oldScans = old?.scans ?? scans
        return { ...(old || {}), scans: [...oldScans, optimisticScan] }
      })

      return { queryKey, optimisticId }
    },
    onSuccess: (data, body, context) => {
      pendingOnlineRef.current.delete(body?.codigo_caja)
      if (Array.isArray(data?.scans)) {
        qc.setQueryData(['despacho-folio-scans', folioId], (old) => ({ ...(old || {}), scans: data.scans }))
      } else if (data?.scan) {
        qc.setQueryData(['despacho-folio-scans', folioId], (old) => ({
          ...(old || {}),
          scans: (old?.scans ?? scans).map(scan => scan.id === context?.optimisticId ? data.scan : scan),
        }))
      }
      // If this was the box scan a pending-SKU prompt is waiting on, attach its
      // real scanId now. Using the mutation-level onSuccess (not a per-call
      // callback passed to mutate()) because per-call callbacks silently never
      // fire if the component briefly has no active listeners when the response
      // lands — that dropped the scanId and left the SKU stuck in "processing".
      setPendingSku((prev) => {
        if (!prev || prev.scanId || prev.rawCode !== body?.codigo_caja) return prev
        const insertedList = Array.isArray(data?.scans) ? data.scans : (data?.scan ? [data.scan] : [])
        const inserted = insertedList.find(s => s.codigo_caja === body?.codigo_caja)
        return inserted ? { ...prev, scanId: inserted.id } : prev
      })
      qc.invalidateQueries({ queryKey: ['despacho-folio', folioId] })
      qc.invalidateQueries({ queryKey: ['despacho-ordenes-dispatch'] })
      const matchedOrderNo = body?.matched_order_no
      if (matchedOrderNo) {
        const matchedOrder = orders.find(order => order.outbound_order_no === matchedOrderNo)
        const expected = matchedOrder ? getOrderExpectedCount(matchedOrder) : 0
        if (expected > 0) {
          const scansAfterSave = Array.isArray(data?.scans)
            ? data.scans
            : (qc.getQueryData(['despacho-folio-scans', folioId])?.scans || [])
          const scanned = scansAfterSave.filter(scan => scan.matched_order_no === matchedOrderNo).length
          if (scanned === expected) {
            addToast(t('desp.validar.destino.ordenCompletaAlert')
              .replace('{orden}', matchedOrderNo)
              .replace('{count}', String(scanned)), 'warning')
          } else if (scanned > expected) {
            addToast(t('desp.validar.destino.ordenExcedidaAlert')
              .replace('{orden}', matchedOrderNo)
              .replace('{scanned}', String(scanned))
              .replace('{expected}', String(expected)), 'error')
          }
        }
      }
    },
    onError: (err, body, context) => {
      pendingOnlineRef.current.delete(body?.codigo_caja)
      const status = err?.response?.status
      const isTransient = !status || status >= 500
      if (isTransient) {
        // Retries above are exhausted but the connection is still flaky, not a real
        // rejection — the scan must never be silently lost. Keep the optimistic entry
        // on screen (don't revert it) and queue it exactly like the explicit-offline
        // branch above; syncModuleQueue() already knows how to replay this type.
        useOfflineStore.getState().enqueueModule({
          type: 'despacho_folio_scan',
          payload: { folioId, body },
        })
        setPendingOfflineScans(p => [...p, { code: body?.codigo_caja, matchedOrderNo: body?.matched_order_no }])
        addToast(t('desp.offline.unstableQueued').replace('{code}', String(body?.codigo_caja)), 'warning')
        setTimeout(() => focusScan(), 50)
        return
      }
      if (context?.queryKey && context?.optimisticId) {
        qc.setQueryData(context.queryKey, (old) => ({
          ...(old || {}),
          scans: (old?.scans ?? []).filter(scan => scan.id !== context.optimisticId),
        }))
      }
      const code = err?.response?.data?.code
      const msg = err?.response?.data?.error || 'Error registrando escaneo'
      if (code === 'DUPLICATE_IN_FOLIO') {
        setErrorModal({ type: 'duplicate', message: msg })
      } else if (code === 'DUPLICATE_CROSS_FOLIO' || code === 'DUPLICATE_ORDER_BOX') {
        setErrorModal({ type: 'cross_folio', message: msg, folio_numero: err?.response?.data?.folio_numero })
      } else {
        addToast(msg, 'error')
      }
      setTimeout(() => focusScan(), 50)
    },
  })

  const { mutate: doSetSku } = useMutation({
    mutationKey: ['despacho-set-sku', folioId],
    mutationFn: ({ scanId, skuValor }) => setFolioScanSku(folioId, scanId, { sku_valor: skuValor }),
    onMutate: async ({ scanId, skuValor }) => {
      const queryKey = ['despacho-folio-scans', folioId]
      await qc.cancelQueries({ queryKey })
      const previous = qc.getQueryData(queryKey)
      qc.setQueryData(queryKey, (old) => ({
        ...(old || {}),
        scans: (old?.scans ?? scans).map(s => s.id === scanId ? { ...s, sku_valor: skuValor } : s),
      }))
      return { queryKey, previous }
    },
    onSuccess: (data) => {
      if (Array.isArray(data?.scans)) {
        qc.setQueryData(['despacho-folio-scans', folioId], (old) => ({ ...(old || {}), scans: data.scans }))
      }
      qc.invalidateQueries({ queryKey: ['despacho-folio', folioId] })
    },
    onError: (err, vars, context) => {
      if (context?.queryKey) qc.setQueryData(context.queryKey, context.previous)
      addToast(err?.response?.data?.error || 'Error registrando SKU', 'error')
    },
  })

  // The operator can scan the SKU before the box insert's response comes back
  // (see the pendingSku resolution in handleScan) — once the scanId lands here,
  // apply whatever SKU value was queued in the meantime.
  useEffect(() => {
    if (pendingSku?.scanId && pendingSku?.queuedSkuValue) {
      doSetSku({ scanId: pendingSku.scanId, skuValor: pendingSku.queuedSkuValue })
      setPendingSku(null)
    }
  }, [pendingSku, doSetSku])

  const { mutate: doDeleteScan } = useMutation({
    mutationFn: (scanId) => deleteFolioScan(folioId, scanId),
    // Remove it from the tarima view immediately instead of waiting on a full
    // invalidate+refetch round trip — that lag is what made deletes feel stuck.
    onMutate: async (scanId) => {
      const queryKey = ['despacho-folio-scans', folioId]
      await qc.cancelQueries({ queryKey })
      const previous = qc.getQueryData(queryKey)
      qc.setQueryData(queryKey, (old) => ({
        ...(old || {}),
        scans: (old?.scans ?? []).filter(scan => scan.id !== scanId),
      }))
      return { previous, queryKey }
    },
    onSuccess: (data) => {
      // The delete response already returns the authoritative scan list — write it
      // straight into the cache instead of triggering a second network round trip.
      if (Array.isArray(data?.scans)) {
        qc.setQueryData(['despacho-folio-scans', folioId], (old) => ({ ...(old || {}), scans: data.scans }))
      }
      qc.invalidateQueries({ queryKey: ['despacho-folio', folioId] })
      qc.invalidateQueries({ queryKey: ['despacho-ordenes-dispatch'] })
      addToast('Escaneo eliminado', 'success')
    },
    onError: (err, scanId, context) => {
      if (context?.queryKey) qc.setQueryData(context.queryKey, context.previous)
      addToast(err?.response?.data?.error || 'Error eliminando escaneo', 'error')
    },
  })

  const { mutate: doMoveScan, isPending: movingScan } = useMutation({
    mutationFn: ({ scanId, tarimaRef }) => moveFolioScanTarima(folioId, scanId, { tarima_ref: tarimaRef }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['despacho-folio-scans', folioId] })
      setMoveModal({ open: false, scan: null, target: '' })
      addToast(t('desp.validar.destino.tarimaMovida'), 'success')
      setTimeout(() => focusScan(), 60)
    },
    onError: (err) => addToast(err?.response?.data?.error || t('desp.validar.destino.tarimaMoverError'), 'error'),
  })

  const { mutate: doRemoveDestinationOrder, isPending: removingDestinationOrder } = useMutation({
    mutationFn: ({ orderId }) => removeDestinationOrder(folioId, orderId),
    onSuccess: (data, variables) => {
      if (data?.folio || Array.isArray(data?.orders)) {
        qc.setQueryData(['despacho-folio', folioId], data)
      }
      qc.setQueryData(['despacho-folio-scans', folioId], (old) => ({
        ...(old || {}),
        scans: (old?.scans ?? scans).filter(scan => (
          scan.folio_order_id !== variables.orderId && scan.matched_order_no !== variables.orderNo
        )),
      }))
      setRemoveOrderModal({ open: false, order: null })
      qc.invalidateQueries({ queryKey: ['despacho-folio', folioId] })
      qc.invalidateQueries({ queryKey: ['despacho-folio-scans', folioId] })
      qc.invalidateQueries({ queryKey: ['despacho-folios'] })
      qc.invalidateQueries({ queryKey: ['despacho-ordenes-dispatch'] })
      addToast(t('desp.validar.destino.removeOrderSuccess'), 'success')
      setTimeout(() => focusScan(), 80)
    },
    onError: (err) => addToast(err?.response?.data?.error || t('desp.validar.destino.removeOrderError'), 'error'),
  })

  const { mutate: doAddOrder, isPending: addingOrder } = useMutation({
    mutationFn: (body) => addOrder(folioId, body),
    onSuccess: (data) => {
      if (data?.folio || data?.orders) {
        qc.setQueryData(['despacho-folio', folioId], data)
      }
      qc.invalidateQueries({ queryKey: ['despacho-folio', folioId] })
      qc.invalidateQueries({ queryKey: ['despacho-folios'] })
      qc.invalidateQueries({ queryKey: ['despacho-ordenes-dispatch'] })
      setShowAddOrder(false)
      setLookupResult(null)
      setAddForm({ outbound_order_no: '', destinatario: '', bultos: '', bultos_esperados: null, outbound_date: null })
      addToast(`Orden ${pendingOrderNoRef.current || ''} agregada al folio`, 'success')
      setTimeout(() => focusScan(), 80)
    },
    onError: (err) => addToast(err?.response?.data?.error || 'Error agregando orden al folio', 'error'),
  })

  const addOrderNo = addForm.outbound_order_no.trim()
  const isDuplicateInFolio = !!addOrderNo && orders.some((order) => order.outbound_order_no === addOrderNo)
  const primaryDestinatario = folio?.destino || orders.find((order) => order.destinatario)?.destinatario || null

  const openAddOrder = useCallback(() => {
    setShowAddOrder(true)
    setLookupLoading(false)
    setLookupResult(null)
    setAddForm({ outbound_order_no: '', destinatario: '', bultos: '', bultos_esperados: null, outbound_date: null })
    setTimeout(() => lookupRef.current?.focus(), 100)
  }, [])

  const closeAddOrder = useCallback(() => {
    if (addingOrder) return
    setShowAddOrder(false)
    setLookupResult(null)
    setAddForm({ outbound_order_no: '', destinatario: '', bultos: '', bultos_esperados: null, outbound_date: null })
    setTimeout(() => focusScan(), 80)
  }, [addingOrder])

  const handleLookup = useCallback(async (code) => {
    const raw = String(code || '').trim()
    if (!raw) return
    const normalized = normalizeScanCode(raw)
    setLookupLoading(true)
    setLookupResult(null)
    try {
      let found = null
      for (const variant of generateCodeVariations(normalized || raw, false)) {
        found = await findOrderByBarcode(variant)
        if (found) break
      }

      if (found) {
        const detail = await getOutboundDetail(found.outboundOrderNo || raw)
        const enriched = {
          ...found,
          ...(detail?.data || {}),
          outboundBoxCount: detail?.data?.outboundBoxCount || found.outboundBoxCount || null,
        }
        setLookupResult(enriched)
        setAddForm({
          outbound_order_no: enriched.outboundOrderNo || raw,
          destinatario: getDestinoName(enriched),
          bultos: '',
          bultos_esperados: enriched.outboundBoxCount || null,
          outbound_date: getOrderDateKey(enriched) || null,
        })
      } else {
        addToast('Orden no encontrada en hojas; completa los datos manualmente', 'warning')
        setAddForm((prev) => ({ ...prev, outbound_order_no: raw }))
      }
    } catch {
      // getOutboundDetail doesn't catch its own sheet-fetch failures, and
      // try/finally alone doesn't stop that from propagating as an uncaught
      // promise — give the operator something instead of silence.
      addToast('No se pudo buscar la orden; intenta de nuevo', 'error')
    } finally {
      setLookupLoading(false)
    }
  }, [addToast])

  const handleConfirmAddOrder = useCallback(() => {
    if (!addForm.outbound_order_no.trim()) return

    pendingOrderNoRef.current = addForm.outbound_order_no.trim()
    const fallbackExpected = parseInt(addForm.bultos, 10) || 1
    const expected = Number(addForm.bultos_esperados ?? fallbackExpected) || fallbackExpected

    doAddOrder({
      outbound_order_no: addForm.outbound_order_no.trim(),
      destinatario: addForm.destinatario.trim() || null,
      bultos: 0,
      bultos_esperados: expected,
      outbound_date: addForm.outbound_date || null,
      notas: JSON.stringify({
        manual_added: true,
        destino: addForm.destinatario.trim() || null,
        outbound_date: addForm.outbound_date || null,
        outboundBoxCount: expected,
        logisticsTrackNo: lookupResult?.logisticsTrackNo || null,
        thirdOrderNo: lookupResult?.thirdOrderNo || null,
        fbaShipmentId: lookupResult?.fbaShipmentId || null,
        remark: lookupResult?.remark || null,
        logisticsChannel: lookupResult?.logisticsChannel || null,
        allCustomizeCodes: Array.isArray(lookupResult?.allCustomizeCodes) ? lookupResult.allCustomizeCodes : [],
      }),
    })
  }, [addForm, doAddOrder, lookupResult])

  const requestAddScan = useCallback((payload, { skipOverLimit = false } = {}) => {
    // Never POST while offline or against a folio not yet created on the server
    if (isOffline) {
      useOfflineStore.getState().enqueueModule({ type: 'despacho_folio_scan', payload: { folioId, body: payload } })
      setPendingOfflineScans(p => [...p, { code: payload?.codigo_caja, matchedOrderNo: payload?.matched_order_no ?? null }])
      addToast(t('desp.offline.queued').replace('{code}', String(payload?.codigo_caja)), 'info')
      return
    }
    const matchedOrderNo = payload?.matched_order_no
    if (!skipOverLimit && matchedOrderNo) {
      const matchedOrder = orders.find(order => order.outbound_order_no === matchedOrderNo)
      const expected = matchedOrder ? getOrderExpectedCount(matchedOrder) : 0
      const scanned = scans.filter(scan => scan.matched_order_no === matchedOrderNo).length
      if (expected > 0 && scanned >= expected) {
        setOverLimitModal({ open: true, payload, scanned, expected })
        return
      }
    }
    if (payload?.codigo_caja) pendingOnlineRef.current.add(payload.codigo_caja)
    doAddScan(payload)
  }, [doAddScan, getOrderExpectedCount, orders, scans, isOffline, folioId, addToast])

  const submitOverLimitScan = useCallback(() => {
    if (!overLimitModal.payload) return
    const code = overLimitModal.payload.codigo_caja
    if (code) pendingOnlineRef.current.add(code)
    doAddScan(overLimitModal.payload)
    setOverLimitModal({ open: false, payload: null, scanned: 0, expected: 0 })
    setTimeout(() => focusScan(), 100)
  }, [doAddScan, overLimitModal.payload])

  const cancelPendingRelabel = useCallback(() => {
    setPendingRelabel(null)
    setTimeout(() => focusScan(), 80)
  }, [focusScan])

  const cancelPendingSku = useCallback(() => {
    setPendingSku(null)
    setTimeout(() => focusScan(), 80)
  }, [focusScan])

  const handleScan = useCallback((rawInput) => {
    const raw = String(rawInput || '').trim()
    if (!raw) return
    const variants = buildScanCodeVariants(raw)
    const code = variants[0] || ''
    focusScan()
    if (!code) return

    // Second scan of a pending SKU request: this input must be the product's SKU
    // code, not a fresh box. Stored directly on the box's own scan record (never a
    // separate row) so it never touches duplicate detection or box counts.
    if (pendingSku) {
      const meta = orderMetaByNo.get(pendingSku.matchedOrderNo) || {}
      if (!matchesProductSku(meta, code)) {
        addToast(t('desp.validar.destino.skuNoCoincide'), 'error')
        return
      }
      // Scoped to this order only — the same SKU commonly repeats across different
      // orders in the same folio/destino, so a folio-wide check was rejecting valid
      // scans as false duplicates.
      const alreadyUsed = scans.some(s => s.matched_order_no === pendingSku.matchedOrderNo && normalizeCodeFast(s.sku_valor || '') === code)
      if (alreadyUsed) {
        setErrorModal({ type: 'duplicate', code })
        return
      }
      if (pendingSku.scanId) {
        // The box's own scan record already exists server-side — patch the SKU
        // straight onto it, no extra record involved.
        doSetSku({ scanId: pendingSku.scanId, skuValor: code })
        setPendingSku(null)
      } else if (isOffline) {
        // The box scan itself is still queued offline (no server id yet), so there
        // is nothing to patch — fall back to the legacy cascaded record so the SKU
        // isn't lost; it still resolves back to a single row once both records
        // reach the server and relabelSkuLinks cross-references them.
        useOfflineStore.getState().enqueueModule({
          type: 'despacho_folio_scan',
          payload: {
            folioId,
            body: {
              codigo_caja: code, tarima_ref: currentTarimaRef, matched_order_no: pendingSku.matchedOrderNo,
              codigo_caja_previo: pendingSku.rawCode, es_sku: true,
            },
          },
        })
        addToast(t('desp.offline.queuedSku').replace('{code}', String(code)), 'info')
        setPendingSku(null)
      } else {
        // Online, but the box insert this SKU belongs to hasn't come back from the
        // server yet (operator scanned fast) — queue the value and apply it via
        // doSetSku the moment the scanId lands (see the effect below), instead of
        // wrongly treating a fast-but-online scan as offline.
        setPendingSku((prev) => (prev ? { ...prev, queuedSkuValue: code } : prev))
        addToast(t('desp.validar.destino.procesandoCaja'), 'info')
      }
      return
    }

    // Second scan of a pending relabel: this input is now dedicated to matching the
    // new-label code, not to picking up a fresh box.
    if (pendingRelabel) {
      const scannedBase = normalizeBaseCode(code)
      if (!scannedBase || scannedBase !== pendingRelabel.expectedNewBase) {
        addToast(t('desp.validar.destino.etiquetaNoCoincide'), 'error')
        return
      }
      if (hasCodeVariant(scannedCodeVariants, variants) || pendingOnlineRef.current.has(code)) {
        setErrorModal({ type: 'duplicate', code })
        return
      }
      const relabelPayload = {
        codigo_caja: code,
        tarima_ref: currentTarimaRef,
        matched_order_no: pendingRelabel.matchedOrderNo,
        codigo_caja_previo: pendingRelabel.rawCode,
        reetiquetado: true,
      }
      // The relabel scan just submitted is its own complete record. If this order
      // also still needs the SKU, chain straight into that request next instead of
      // making the operator scan a fresh box first.
      const relabelOrderNo = pendingRelabel.matchedOrderNo
      const meta = orderMetaByNo.get(relabelOrderNo) || {}
      // Once ANY box on this order has a recorded SKU value, the order-level
      // requirement is done — one validation per order is enough, no need to
      // re-derive the match against the remark on every later box.
      const skuAlreadySatisfied = scans.some(s => s.matched_order_no === relabelOrderNo && (s.sku_valor || s.es_sku))
      const needsSkuNext = orderNeedsProductLabel(meta) && !skuAlreadySatisfied
      // Set the pending-SKU gate synchronously, before the box insert even goes out
      // — otherwise a fast operator scanning the SKU before the server responds
      // would fall through to the normal scan path instead of being recognized as
      // the SKU step, and the scanId-less resolver would wrongly treat it as
      // offline. The scanId is attached to this same state once the insert lands.
      if (needsSkuNext) {
        setPendingSku({ matchedOrderNo: relabelOrderNo, rawCode: code })
      }
      if (isOffline) {
        useOfflineStore.getState().enqueueModule({
          type: 'despacho_folio_scan',
          payload: { folioId, body: relabelPayload },
        })
        setPendingOfflineScans(p => [...p, { code, matchedOrderNo: pendingRelabel.matchedOrderNo }])
        addToast(t('desp.offline.queued').replace('{code}', String(code)), 'info')
      } else {
        // scanId gets attached to pendingSku from the mutation's own onSuccess
        // once this insert lands — see doAddScan above.
        requestAddScan(relabelPayload)
      }
      setPendingRelabel(null)
      return
    }

    // Duplicate check (server scans + offline queue + locally pending)
    if (hasCodeVariant(scannedCodeVariants, variants) || pendingOnlineRef.current.has(code)) {
      setErrorModal({ type: 'duplicate', code })
      return
    }

    const baseCode = normalizeBaseCode(code)

    // Match by outbound_order_no, logisticsTrackNo, thirdOrderNo, or scanned base
    // against a prebuilt index for orders already inside this folio.
    const match =
      findFirstVariantMatch(orderCodeLookup.variants, variants) ||
      orderCodeLookup.bases.get(baseCode) ||
      null

    if (!match) {
      const externalMatch = findFirstVariantMatch(externalCodeLookup.variants, variants)
      const activeDate = [...orderMetaByNo.values()].find(meta => meta.outboundDate)?.outboundDate || ''
      const activeDestino = String(folio?.destino || '').trim()
      let message = null

      if (externalMatch) {
        const sameDate = activeDate && externalMatch.dateKey === activeDate
        const sameDestino = activeDestino && externalMatch.destino === activeDestino
        if (sameDate && !sameDestino) {
          message = `El codigo pertenece a la fecha ${externalMatch.dateKey}, pero a otro destino: ${externalMatch.destino || 'sin destino'}. Orden ${externalMatch.orderNo}.`
        } else if (!sameDate) {
          message = `El codigo pertenece a otra fecha (${externalMatch.dateKey || 'sin fecha'}) y destino ${externalMatch.destino || 'sin destino'}. Orden ${externalMatch.orderNo}.`
        } else {
          message = `El codigo existe en WMS, pero no esta dentro del pool activo de este folio. Orden ${externalMatch.orderNo}.`
        }
      }

      setErrorModal({ type: 'nomatch', code, allowForce: true, message })
      setTimeout(() => focusScan(), 100)
      return
    }

    const matchedOrderNo = match.orderNo
    const matchedMeta = orderMetaByNo.get(matchedOrderNo) || {}

    // The WMS remark describes the relabel as a single old->new pair for the whole
    // order (same as the SKU change), not one per physical box — there's no
    // per-box "expected new label" to compare against for orders with several
    // boxes. So once ANY box on this order has confirmed the relabel, the
    // order-level requirement is done and later boxes skip the gate entirely.
    const relabelAlreadySatisfied = scans.some(s => s.matched_order_no === matchedOrderNo && s.reetiquetado)

    // Whether this scan already lands on the order's new-label base — compared by
    // value, not by which WMS field it matched through, since a box's own
    // customizeCode can coincidentally share the new label's base too.
    const scannedIsNewLabel = baseCode && baseCode === newLabelBase(matchedMeta)

    // Relabel gate: checked first — a box that still needs its new label must get
    // that confirmed before anything else, including the SKU. Only when the folio
    // requires it, this scan isn't already the new label itself, the match isn't
    // the product/SKU code, and the order actually needs relabeling (old/new label
    // bases differ). A box already scanned on its new label passes straight
    // through — there's nothing left to compare it against.
    if (folio?.validar_etiquetado && !relabelAlreadySatisfied && !scannedIsNewLabel && match.field !== 'productSku' && orderNeedsRelabel(matchedMeta)) {
      setPendingRelabel({ rawCode: code, matchedOrderNo, expectedNewBase: newLabelBase(matchedMeta) })
      return
    }

    // A box scanned directly by its new-label code already satisfies the relabel
    // requirement in one step (no old-label prompt needed) — flag it the same as a
    // two-step relabel so the Validación icon shows it as done.
    const directNewLabelMatch = !!(
      folio?.validar_etiquetado && scannedIsNewLabel && orderNeedsRelabel(matchedMeta)
    )
    const relabelFlag = directNewLabelMatch ? { reetiquetado: true } : {}

    // SKU gate: the box scan itself is recorded as its own normal scan first — never
    // discarded — then this chains into asking for the SKU as a second, separate
    // record. Keeping the box's own code as a real scan (instead of replacing it
    // with the SKU) is what keeps a later duplicate scan of that same box caught by
    // the ordinary duplicate check above.
    if (match.field !== 'productSku' && orderNeedsProductLabel(matchedMeta)) {
      // Once ANY box on this order has a recorded SKU value, the order-level
      // requirement is done — one validation per order is enough.
      const skuAlreadySatisfied = scans.some(s => s.matched_order_no === matchedOrderNo && (s.sku_valor || s.es_sku))
      if (!skuAlreadySatisfied) {
        // Set the pending-SKU gate synchronously, before the box insert even goes
        // out — otherwise a fast operator scanning the SKU before the server
        // responds would fall through to the normal scan path instead of being
        // recognized as the SKU step. The scanId is attached once the insert lands.
        setPendingSku({ matchedOrderNo, rawCode: code })
        if (isOffline) {
          useOfflineStore.getState().enqueueModule({
            type: 'despacho_folio_scan',
            payload: { folioId, body: { codigo_caja: code, tarima_ref: currentTarimaRef, matched_order_no: matchedOrderNo, ...relabelFlag } },
          })
          setPendingOfflineScans(p => [...p, { code, matchedOrderNo }])
          addToast(t('desp.offline.queued').replace('{code}', String(code)), 'info')
        } else {
          // scanId gets attached to pendingSku from the mutation's own onSuccess
          // once this insert lands — see doAddScan above.
          requestAddScan({ codigo_caja: code, tarima_ref: currentTarimaRef, matched_order_no: matchedOrderNo, ...relabelFlag })
        }
        return
      }
    }

    if (isOffline) {
      const offlineBody = { codigo_caja: code, tarima_ref: currentTarimaRef, matched_order_no: matchedOrderNo, ...relabelFlag }
      useOfflineStore.getState().enqueueModule({
        type: 'despacho_folio_scan',
        payload: { folioId, body: offlineBody },
      })
      setPendingOfflineScans(p => [...p, { code, matchedOrderNo }])
      addToast(t('desp.offline.queued').replace('{code}', String(code)), 'info')
      return
    }

    requestAddScan({ codigo_caja: code, tarima_ref: currentTarimaRef, matched_order_no: matchedOrderNo, ...relabelFlag })
  }, [pendingSku, pendingRelabel, scans, scannedCodeVariants, orderCodeLookup, externalCodeLookup, orderMetaByNo, folio?.destino, folio?.validar_etiquetado, currentTarimaRef, isOffline, folioId, requestAddScan, doSetSku, addToast, t])

  const openForceModal = useCallback((code) => {
    setErrorModal(null)
    setForceModal({ open: true, code: code || '', orderNo: '' })
  }, [])

  const closeForceModal = useCallback(() => {
    setForceModal({ open: false, code: '', orderNo: '' })
    setTimeout(() => focusScan(), 100)
  }, [])

  const submitForceScan = useCallback(() => {
    const code = normalizeScanCode(forceModal.code)
    const orderNo = normalizeCodeFast(forceModal.orderNo)
    if (!code || !orderNo) return
    requestAddScan({ codigo_caja: code, tarima_ref: currentTarimaRef, matched_order_no: orderNo })
    setForceModal({ open: false, code: '', orderNo: '' })
    setTimeout(() => focusScan(), 100)
  }, [forceModal.code, forceModal.orderNo, currentTarimaRef, requestAddScan])

  const submitForceScanNoOrder = useCallback(() => {
    const code = normalizeScanCode(forceModal.code)
    if (!code) return
    requestAddScan({ codigo_caja: code, tarima_ref: currentTarimaRef, matched_order_no: null })
    setForceModal({ open: false, code: '', orderNo: '' })
    setTimeout(() => focusScan(), 100)
  }, [forceModal.code, currentTarimaRef, requestAddScan])

  const openConfirmCerrar = useCallback(() => setShowConfirmCerrar(true), [])
  const openConfirmCancel = useCallback(() => setShowConfirmCancel(true), [])
  const openMoveModal = useCallback((scan) => setMoveModal({ open: true, scan, target: scan.tarima_ref || currentTarimaRef }), [currentTarimaRef])
  const openRemoveOrderModal = useCallback((order) => setRemoveOrderModal({ open: true, order }), [])

  const submitMoveScan = useCallback(() => {
    const scanId = moveModal.scan?.id
    const tarimaRef = normalizeTarimaRef(moveModal.target)
    if (!scanId || !tarimaRef) return
    doMoveScan({ scanId, tarimaRef })
  }, [doMoveScan, moveModal.scan?.id, moveModal.target])

  const submitRemoveOrder = useCallback(() => {
    const order = removeOrderModal.order
    const orderId = order?.id
    if (!orderId || removingDestinationOrder) return
    doRemoveDestinationOrder({ orderId, orderNo: order?.outbound_order_no })
  }, [doRemoveDestinationOrder, removeOrderModal.order, removingDestinationOrder])

  // Server-only actions are blocked with a toast while the folio is a temp id.
  // Move, remove-order and add-order mutations are only reachable through the
  // guarded openers; the service also rejects temp ids as a last line.
  const guarded = useOfflineFolioGuard(folioId, {
    openAddOrder,
    openCerrar: openConfirmCerrar,
    openCancelar: openConfirmCancel,
    openMove: openMoveModal,
    openRemoveOrder: openRemoveOrderModal,
    deleteScan: doDeleteScan,
    cerrar: doCerrar,
    cancelar: doCancelar,
  })

  // KPI counts
  const totalEsperadas = orders.reduce((s, o) => {
    return s + getOrderExpectedCount(o)
  }, 0)
  const totalScaneadas = scans.filter(s => !s.es_sku).length + queuedBoxesTotal
  const pendientes = Math.max(0, totalEsperadas - totalScaneadas)

  // Group scans by tarima
  const scansByTarima = useMemo(() => (
    scans.reduce((acc, s) => {
      const key = s.tarima_ref || 'Sin tarima'
      if (!acc[key]) acc[key] = []
      acc[key].push(s)
      return acc
    }, {})
  ), [scans])
  const tarimaKeys = Object.keys(scansByTarima).sort()
  const tarimaSummary = useMemo(() => (
    tarimaKeys.map((tarima) => ({ tarima, count: scansByTarima[tarima].filter(s => !s.es_sku).length }))
  ), [tarimaKeys, scansByTarima])

  const removeOrderScansCount = useMemo(() => {
    const order = removeOrderModal.order
    if (!order) return 0
    return scans.filter(scan => scan.folio_order_id === order.id || scan.matched_order_no === order.outbound_order_no).length
  }, [removeOrderModal.order, scans])

  const searchedOrders = useMemo(() => {
    let filtered = [...orders]
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim()
      filtered = filtered.filter(o => {
        if (o.outbound_order_no.toLowerCase().includes(q)) return true
        if (o.destinatario?.toLowerCase().includes(q)) return true
        const meta = orderMetaByNo.get(o.outbound_order_no)
        if (meta?.logisticsTrackNo?.toLowerCase().includes(q)) return true
        if (meta?.thirdOrderNo?.toLowerCase().includes(q)) return true
        return false
      })
    }
    return filtered
  }, [orders, searchQuery, orderMetaByNo])

  const statusCounts = useMemo(() => ({
    all: searchedOrders.length,
    pending: searchedOrders.filter(order => {
      const expected = getOrderExpectedCount(order)
      return (validatedCountByOrderNo[order.outbound_order_no] || 0) < (expected || 1)
    }).length,
    complete: searchedOrders.filter(order => {
      const expected = getOrderExpectedCount(order)
      return expected > 0 && (validatedCountByOrderNo[order.outbound_order_no] || 0) >= expected
    }).length,
  }), [searchedOrders, validatedCountByOrderNo, getOrderExpectedCount])

  // Filtered orders for panel
  const filteredOrders = useMemo(() => {
    if (statusFilter === 'complete') {
      return searchedOrders.filter(order => {
        const expected = getOrderExpectedCount(order)
        return expected > 0 && (validatedCountByOrderNo[order.outbound_order_no] || 0) >= expected
      })
    }
    if (statusFilter === 'pending') {
      return searchedOrders.filter(order => {
        const expected = getOrderExpectedCount(order)
        return (validatedCountByOrderNo[order.outbound_order_no] || 0) < (expected || 1)
      })
    }
    return searchedOrders
  }, [searchedOrders, statusFilter, validatedCountByOrderNo, getOrderExpectedCount])

  if (loadingFolio && !folioData) {
    return <div className="flex justify-center py-16"><LoadingSpinner /></div>
  }

  if (isOffline && !folioData) {
    return <OfflineBlockedModal isBlocked message="Los datos del folio no han sido cargados. Restablece la conexión para continuar." />
  }

  // Without this the screen rendered an empty folio (looked blank) when the folio request failed.
  if (folioFailed && !folioData) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
        <AlertCircle className="h-10 w-10 text-danger-500" />
        <p className="max-w-sm text-sm text-warm-700">{t('desp.validar.folioLoadError')}</p>
        <button type="button" className="btn-primary" onClick={() => refetchFolio()}>{t('desp.validar.folioRetry')}</button>
      </div>
    )
  }

  if (folioCerradoNum) {
    return (
      <div className="flex flex-col h-full items-center justify-center gap-6 bg-warm-50/40 px-6">
        <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-success-100 text-success-600">
          <PartyPopper className="w-10 h-10" />
        </div>
        <div className="text-center">
          <p className="text-lg font-bold text-warm-800 mb-1">{t('desp.validar.folioCerrado.title')}</p>
          <p className="text-sm text-warm-500">
            El folio <span className="font-mono font-semibold text-warm-700">{folioCerradoNum}</span> ha sido cerrado y registrado.
          </p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={() => navigate('/despacho/validar')}
            className="btn-primary flex items-center gap-2 px-6 py-2.5">
            <Plus className="w-4 h-4" />
            {t('desp.validar.folioCerrado.nuevaValidacion')}
          </button>
          <button
            onClick={() => navigate(`/despacho/folios/${folioId}`)}
            className="btn-secondary flex items-center gap-2 px-6 py-2.5">
            <ExternalLink className="w-4 h-4" />
            {t('desp.validar.folioCerrado.verFolio')}
          </button>
        </div>
      </div>
    )
  }

  if (folioCanceladoNum) {
    return (
      <div className="flex flex-col h-full items-center justify-center gap-6 bg-warm-50/40 px-6">
        <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-danger-100 text-danger-600">
          <XCircle className="w-10 h-10" />
        </div>
        <div className="text-center">
          <p className="text-lg font-bold text-warm-800 mb-1">{t('desp.validar.folioCancelado.title')}</p>
          <p className="text-sm text-warm-500">
            El folio <span className="font-mono font-semibold text-warm-700">{folioCanceladoNum}</span> fue cancelado.
          </p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={() => navigate('/despacho/validar')}
            className="btn-primary flex items-center gap-2 px-6 py-2.5">
            <Plus className="w-4 h-4" />
            {t('desp.validar.folioCerrado.nuevaValidacion')}
          </button>
          <button
            onClick={() => navigate(`/despacho/folios/${folioId}`)}
            className="btn-secondary flex items-center gap-2 px-6 py-2.5">
            <ExternalLink className="w-4 h-4" />
            {t('desp.validar.folioCerrado.verFolio')}
          </button>
        </div>
      </div>
    )
  }

  const closeErrorModal = () => {
    setErrorModal(null)
    setTimeout(() => focusScan(), 100)
  }

  return (
    <div className="flex h-full flex-col xl:flex-row overflow-hidden relative">

      {/* ── LEFT COLUMN (header + scan stream) ───────────────────────── */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
      {isOffline && (
        <div className="flex items-center gap-2 px-4 py-2 bg-amber-100 border-b border-amber-300 text-amber-800 text-xs font-semibold shrink-0">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          Modo offline — escaneos guardados localmente
          {pendingOfflineScans.length > 0 && <span className="ml-auto bg-amber-200 px-1.5 py-0.5 rounded-full">{pendingOfflineScans.length} pendientes</span>}
        </div>
      )}

      {/* ── HEADER ─────────────────────────────────────────────────────── */}
      <div className="shrink-0 bg-white border-b border-warm-100 px-3 sm:px-5 pt-3 sm:pt-4 pb-3 space-y-2.5 sm:space-y-3">

        {/* Row 1: folio identity + action buttons */}
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:gap-3">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary-100 text-primary-600 shrink-0">
              <MapPin className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="hidden sm:block text-[10px] font-semibold uppercase tracking-[0.18em] text-warm-400 leading-none mb-0.5">
                {t('desp.validar.destino.subtitulo')}
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-mono font-black text-warm-900 text-sm">
                  {folio?.folio_numero || folio?.folio || '—'}
                </span>
                {folio?.destino && (
                  <span className="text-[11px] text-warm-500 font-medium truncate max-w-[140px] sm:max-w-[200px]">
                    {folio.destino}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 rounded-full border border-accent-200 bg-accent-50 px-2 py-0.5 text-[10px] font-bold text-accent-700 shrink-0">
                  <Radio className="w-2.5 h-2.5" />{currentTarimaRef}
                </span>
              </div>
            </div>
            {/* Mobile: orders panel opens as a bottom sheet */}
            <button
              type="button"
              onClick={() => setMobilePanelOpen(true)}
              className="xl:hidden shrink-0 inline-flex h-9 items-center gap-1.5 rounded-xl border border-primary-200 bg-primary-50 px-2.5 text-[11px] font-semibold text-primary-700 transition-colors active:scale-95"
            >
              <PanelRightOpen className="h-3.5 w-3.5" />
              {orders.length}
            </button>
          </div>

          {/* Action buttons — right side of row 1 */}
          <div className="flex flex-wrap items-center gap-2 shrink-0 w-full lg:w-auto lg:justify-end">
            {/* Only offered while the panel is collapsed — when it is open its own
                edge button closes it. Rendered conditionally instead of stacking
                `xl:inline-flex` and `xl:hidden`, where the winner depended on
                Tailwind's output order rather than on the class list. */}
            {!showPanel && (
              <button
                type="button"
                onClick={() => setShowPanel(true)}
                title={t('desp.validar.destino.mostrarPanel')}
                className="hidden xl:inline-flex h-9 w-9 items-center justify-center rounded-xl border border-warm-200 bg-white text-warm-600 shadow-sm transition-all hover:bg-warm-50 hover:text-primary-600 shrink-0"
              >
                <PanelRightOpen size={14} />
              </button>
            )}
            {editable && (
              <button
                type="button"
                onClick={handleNextTarima}
                disabled={!currentTarimaHasScans}
                title={!currentTarimaHasScans ? t('desp.validar.destino.tarimaVacia') : ''}
                className="h-9 inline-flex flex-1 items-center justify-center gap-1.5 px-3 rounded-xl border border-accent-300 bg-accent-50 text-accent-700 text-xs font-semibold hover:bg-accent-100 transition-colors sm:flex-none disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-accent-50"
              >
                <Layers className="w-3 h-3" />
                {t('desp.validar.destino.sigTarima')} ({genTarimaRef(currentTarimaNum + 1)})
              </button>
            )}
            {folio?.estado === 'en_proceso' && canWrite('despacho.folios') && (
              <button onClick={() => guarded.openCerrar()} disabled={cerrando}
                className="btn-success text-xs flex flex-1 items-center justify-center gap-1 h-9 px-3 sm:flex-none">
                {cerrando ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
                {t('desp.validar.destino.cerrarFolio')}
              </button>
            )}
            {canUpdate && isActive && (
              <button onClick={() => guarded.openCancelar()}
                className="btn-danger text-xs flex items-center justify-center gap-1 h-9 px-3">
                <XCircle className="w-3 h-3" />
                <span className="hidden sm:inline">{t('desp.validar.orden.cancelar')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Row 2: KPI metrics strip */}
        <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
          {[
            { label: t('desp.validar.destino.ordenes'), value: orders.length, accent: 'bg-primary-500', tone: 'text-warm-900' },
            { label: t('desp.validar.destino.esperadas'), value: totalEsperadas || '—', accent: 'bg-warm-400', tone: 'text-warm-900' },
            { label: t('desp.validar.destino.escaneadas'), value: totalScaneadas, accent: 'bg-success-500', tone: totalScaneadas > 0 ? 'text-success-600' : 'text-warm-400' },
            { label: t('desp.validar.destino.pendientes'), value: pendientes, accent: pendientes > 0 ? 'bg-danger-500' : 'bg-success-500', tone: pendientes > 0 ? 'text-danger-500' : 'text-success-600' },
          ].map(({ label, value, accent, tone }) => (
            <div key={label} className="min-w-0 rounded-xl border border-warm-200 bg-warm-50 px-2 py-1.5 sm:px-3 sm:py-2">
              <div className="flex items-center gap-1.5 mb-0.5 sm:mb-1">
                <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${accent}`} />
                <span className="text-[9px] sm:text-[10px] font-semibold text-warm-400 uppercase tracking-wider leading-none truncate">{label}</span>
              </div>
              <span className={`font-mono font-black tabular-nums text-lg sm:text-2xl leading-none ${tone}`}>{value}</span>
            </div>
          ))}
          {loadingScans && <Loader2 className="w-3.5 h-3.5 animate-spin text-warm-400 self-center" />}
        </div>

        {/* Relabel gate — waiting on the second scan (new label) */}
        {pendingRelabel && (
          <div className="flex items-center gap-2.5 rounded-xl border border-warning-300 bg-warning-50 px-3 py-2.5">
            <AlertCircle className="w-4 h-4 text-warning-600 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-warning-800">{t('desp.validar.destino.esperandoEtiquetaNueva')}</p>
              <p className="text-[11px] text-warning-700 truncate">
                {t('desp.validar.destino.ordenLabel')}: <span className="font-mono font-semibold">{pendingRelabel.matchedOrderNo}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={cancelPendingRelabel}
              className="shrink-0 inline-flex h-8 items-center gap-1 rounded-lg border border-warning-300 bg-white px-2.5 text-[11px] font-semibold text-warning-700 hover:bg-warning-100 transition-colors"
            >
              <X className="w-3 h-3" />{t('common.cancel')}
            </button>
          </div>
        )}

        {/* SKU gate — waiting on the product-label scan */}
        {pendingSku && (
          <div className="flex items-center gap-2.5 rounded-xl border border-accent-300 bg-accent-50 px-3 py-2.5">
            <Barcode className="w-4 h-4 text-accent-600 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-accent-800">{t('desp.validar.destino.solicitarSku')}</p>
              <p className="text-[11px] text-accent-700 truncate">
                {t('desp.validar.destino.ordenLabel')}: <span className="font-mono font-semibold">{pendingSku.matchedOrderNo}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={cancelPendingSku}
              className="shrink-0 inline-flex h-8 items-center gap-1 rounded-lg border border-accent-300 bg-white px-2.5 text-[11px] font-semibold text-accent-700 hover:bg-accent-100 transition-colors"
            >
              <X className="w-3 h-3" />{t('common.cancel')}
            </button>
          </div>
        )}

        {/* Row 3: scan input — desktop only; phones/PDAs use the pinned bottom bar */}
        <div className="hidden sm:block">
          <ScanInputBar
            inputRef={scanRef}
            onSubmit={handleScan}
            placeholder={pendingSku ? t('desp.validar.destino.ingresaSkuPlaceholder') : t('desp.validar.orden.scanPlaceholder')}
            buttonLabel={t('desp.validar.orden.validarBtn')}
            disabled={!editable}
            badge={pendingSku ? { icon: <Barcode className="h-3 w-3" />, label: t('desp.validar.destino.escanearSku'), code: `${t('desp.validar.destino.cajaLabel')}: ${pendingSku.rawCode}` } : null}
          />
        </div>

        {/* Row 4: scan hint */}
        <p className="hidden sm:flex text-[11px] text-warm-400 items-center gap-1.5">
          <Clock3 className="w-3 h-3" />
          {t('desp.validar.destino.scanHint')}
          <span className="mx-1 text-warm-300">·</span>
          {editable ? `${t('desp.validar.destino.tarimaActiva')}: ${currentTarimaRef}` : `Folio ${folio?.estado || ''}`}
        </p>
      </div>

      {/* ── SCAN STREAM ───────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-warm-100 bg-warm-50/70 shrink-0 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-warm-700">{t('desp.validar.destino.flujo')}</span>
              <span className="text-[11px] text-warm-400 tabular-nums">{scans.length} total</span>
            </div>
            {tarimaSummary.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {tarimaSummary.map(({ tarima, count }) => (
                  <span
                    key={tarima}
                    className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 shadow-sm ${
                      tarima === currentTarimaRef
                        ? 'border-accent-300 bg-accent-100 text-accent-800'
                        : 'border-warm-200 bg-white text-warm-700'
                    }`}
                  >
                    <span className="text-xs font-black">{tarima}</span>
                    <span className="rounded-full bg-white/80 px-2 py-0.5 text-sm font-black tabular-nums">{count}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto">
            {scans.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full py-16 text-warm-300">
                <ScanLine className="w-8 h-8 mb-2 opacity-40" />
                <p className="text-xs">{t('desp.validar.destino.sinEscaneos')}</p>
              </div>
            ) : (
              <div className="divide-y divide-warm-50">
                {tarimaKeys.slice().reverse().map(tarima => (
                  <div key={tarima}>
                    <div className="flex items-center gap-2 px-4 py-2.5 bg-warm-50/90 sticky top-0 z-[2] border-b border-warm-100">
                      <Layers className="w-4 h-4 text-accent-600 shrink-0" />
                      <span className="text-sm font-black text-accent-800">{tarima}</span>
                      <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-accent-100 px-3 py-1 text-sm font-black text-accent-800 tabular-nums">
                        {scansByTarima[tarima].filter(s => !s.es_sku).length}
                        <span className="text-[10px] font-bold uppercase tracking-wide">{t('desp.validar.destino.cajasTotal')}</span>
                      </span>
                    </div>
                    {[...scansByTarima[tarima]]
                      .sort((a, b) => new Date(a.validated_at || a.created_at || 0) - new Date(b.validated_at || b.created_at || 0))
                      .map((s, i) => {
                      const isSkuScan = !!s.es_sku
                      // The current format: SKU lives on the box's own record. The
                      // legacy format (older test data): a separate es_sku=true row
                      // cross-referenced back to its box via relabelSkuLinks.
                      const ownSkuValue = !isSkuScan ? s.sku_valor : null
                      const linkedSkuValue = !isSkuScan && !ownSkuValue && s.reetiquetado && s.matched_order_no
                        ? relabelSkuLinks.skuByPrevio.get(`${s.matched_order_no}::${s.codigo_caja}`) : null
                      const linkedToRelabel = isSkuScan && s.matched_order_no && s.codigo_caja_previo
                        && relabelSkuLinks.relabelKeys.has(`${s.matched_order_no}::${s.codigo_caja_previo}`)
                      return (
                      <div key={`${tarima}-${s.id || s.codigo_caja || 'scan'}-${i}`} className={`flex items-center gap-2.5 px-4 py-2.5 group hover:bg-warm-50 transition-colors ${
                        i === 0 ? 'bg-primary-50/30' : ''
                      }`}>
                        <span className="w-5 text-right text-[10px] text-warm-400 tabular-nums shrink-0">
                          {i + 1}
                        </span>
                        {s.__optimistic
                          ? <Loader2 className="w-3 h-3 text-primary-500 shrink-0 animate-spin" />
                          : <Check className="w-3 h-3 text-success-500 shrink-0" />
                        }
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {isSkuScan ? (
                              <>
                                {/* Always the box-code cell — the box code leads, the SKU never
                                    appears alone even if codigo_caja_previo is unexpectedly missing. */}
                                <span className="font-mono text-xs font-semibold text-warm-800">
                                  {s.codigo_caja_previo || 'SKU'}
                                </span>
                                <span className="font-mono text-xs font-semibold text-success-700">
                                  SKU: {s.codigo_caja}
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="font-mono text-xs font-semibold text-warm-800">{s.codigo_caja}</span>
                                {ownSkuValue && (
                                  <span className="font-mono text-xs font-semibold text-success-700">
                                    SKU: {ownSkuValue}
                                  </span>
                                )}
                              </>
                            )}
                            {!s.matched_order_no ? (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-warning-100 border border-warning-200 text-[9px] font-bold text-warning-700">
                                <AlertCircle className="w-2.5 h-2.5" />{t('desp.validar.destino.sinOrden')}
                              </span>
                            ) : (
                              <>
                                <span className="text-warm-300 text-[11px] select-none">·</span>
                                <span className="text-[11px] text-accent-600 font-mono font-semibold">{s.matched_order_no}</span>
                              </>
                            )}
                            {(s.reetiquetado || linkedToRelabel) && (
                              <span
                                title={t('desp.validar.destino.reetiquetada')}
                                className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-success-100 text-success-700"
                              >
                                <Tag className="h-2.5 w-2.5" />
                              </span>
                            )}
                            {(isSkuScan || ownSkuValue || linkedSkuValue) && (
                              <span
                                title={`SKU: ${isSkuScan ? s.codigo_caja : (ownSkuValue || linkedSkuValue)}`}
                                className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-success-100 text-success-700"
                              >
                                <Barcode className="h-2.5 w-2.5" />
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] text-warm-400">{fmtDateTime(s.validated_at)}</span>
                        </div>
                        {editable && !s.__optimistic && !isOffline && (
                          // Touch devices have no hover — the actions stay visible below sm.
                          // Both actions need an immediate server round trip (no offline
                          // queue support), so they're hidden while offline instead of
                          // failing and rolling back silently.
                          <div className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                            <button
                              type="button"
                              onClick={() => guarded.openMove(s)}
                              className="flex h-9 w-9 items-center justify-center rounded-lg text-warm-400 hover:text-accent-600 hover:bg-accent-50 transition-all sm:h-auto sm:w-auto sm:p-1 sm:text-warm-300"
                              title={t('desp.validar.destino.moverTarima')}
                            >
                              <MoveRight className="w-4 h-4 sm:w-3 sm:h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => guarded.deleteScan(s.id)}
                              className="flex h-9 w-9 items-center justify-center rounded-lg text-warm-400 hover:text-danger-500 hover:bg-danger-50 transition-all sm:h-auto sm:w-auto sm:p-1 sm:text-warm-300"
                              title={t('common.delete')}
                            >
                              <Trash2 className="w-4 h-4 sm:w-3 sm:h-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    )})}
                  </div>
                ))}
              </div>
            )}
          </div>
      </div>{/* ── SCAN STREAM end ── */}

      {/* ── MOBILE SCAN BAR — pinned for phones and PDAs ───────────────── */}
      <div
        className="sm:hidden shrink-0 border-t border-warm-100 bg-white px-3 pt-2.5"
        style={{ paddingBottom: 'calc(0.625rem + env(safe-area-inset-bottom, 0px))' }}
      >
        <ScanInputBar
          inputRef={scanRefMobile}
          onSubmit={handleScan}
          placeholder={pendingSku ? t('desp.validar.destino.ingresaSkuPlaceholder') : t('desp.validar.orden.scanPlaceholder')}
          buttonLabel={t('desp.validar.orden.validarBtn')}
          disabled={!editable}
          variant="mobile"
          badge={pendingSku ? { icon: <Barcode className="h-3.5 w-3.5" />, label: t('desp.validar.destino.escanearSku'), code: `${t('desp.validar.destino.cajaLabel')}: ${pendingSku.rawCode}` } : null}
          hint={`${t('desp.validar.mobile.scanHint')} · ${t('desp.validar.destino.tarimaActiva')}: ${currentTarimaRef}`}
        />
      </div>

      </div>{/* ── LEFT COLUMN end ── */}

      {/* Mobile backdrop for the orders bottom sheet */}
      {mobilePanelOpen && (
        <div
          className="xl:hidden fixed inset-0 z-40 bg-black/40 backdrop-blur-sm"
          onClick={() => { setMobilePanelOpen(false); setTimeout(() => focusScan(), 80) }}
        />
      )}

      {/* Right: orders panel — side column from xl, bottom sheet on phones/PDAs */}
      <div className={`shrink-0 relative transition-all ${
        mobilePanelOpen
          ? 'fixed inset-x-0 bottom-0 z-50 h-[82vh] xl:static xl:h-auto xl:z-auto'
          : 'hidden xl:block'
      } ${showPanel ? 'xl:w-[29rem] 2xl:w-[33rem]' : 'xl:w-0'}`}>
        {(showPanel || mobilePanelOpen) && (
        <div className="w-full h-full flex flex-col rounded-t-3xl xl:rounded-none border-t xl:border-t-0 xl:border-l border-warm-100 bg-gradient-to-b from-white via-white to-primary-50/20 shadow-2xl xl:shadow-[-16px_0_34px_-28px_rgba(37,99,235,0.38)] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowPanel(false)}
              title={t('desp.validar.destino.ocultarPanel')}
              className="hidden xl:flex absolute -left-4 top-4 z-20 h-9 w-9 items-center justify-center rounded-xl border border-warm-200 bg-white text-warm-600 shadow-sm transition-all hover:bg-warm-50 hover:text-primary-600"
            >
              <PanelRightClose size={15} />
            </button>
            {/* Panel header */}
            <div className="px-4 sm:px-5 py-3 sm:py-4 border-b border-warm-100 bg-warm-50/50 shrink-0">
              <div className="flex items-center gap-2.5 mb-3 min-w-0">
                <h4 className="min-w-0 flex-1 truncate text-[15px] font-bold text-warm-700">{t('desp.validar.destino.ordenesDestino')}</h4>
                <span className="badge shrink-0 bg-primary-100 text-primary-700 text-xs font-semibold">{orders.length}</span>
                <button
                  type="button"
                  onClick={() => { setMobilePanelOpen(false); setTimeout(() => focusScan(), 80) }}
                  aria-label={t('common.close')}
                  className="xl:hidden order-last shrink-0 flex h-9 w-9 items-center justify-center rounded-xl border border-warm-200 bg-white text-warm-500 transition-colors active:scale-95"
                >
                  <X className="h-4 w-4" />
                </button>
                {editable && (
                  <button
                    type="button"
                    onClick={showAddOrder ? closeAddOrder : guarded.openAddOrder}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-primary-200 bg-white px-2.5 text-[11px] font-semibold text-primary-700 transition-colors hover:bg-primary-50"
                  >
                    {showAddOrder ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                    {showAddOrder ? t('desp.validar.orden.cerrar') : t('desp.validar.orden.agregarOrden')}
                  </button>
                )}
              </div>

              {/* Search */}
              <OrderSearchBox
                onSearchChange={setSearchQuery}
                placeholder={t('desp.validar.destino.searchPlaceholder')}
              />

              {/* Status filters */}
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { k: 'all', l: t('desp.validar.destino.filtroTodas') },
                  { k: 'pending', l: t('desp.validar.destino.filtroPend') },
                  { k: 'complete', l: t('desp.validar.destino.filtroListas') },
                ].map(({ k, l }) => (
                  <button key={k} onClick={() => setStatusFilter(k)}
                    className={`flex-1 h-8 px-2.5 text-xs font-semibold rounded-lg border transition-all ${
                      statusFilter === k
                        ? k === 'complete'
                          ? 'bg-success-100 text-success-700 border-success-200'
                          : k === 'pending'
                          ? 'bg-danger-100 text-danger-700 border-danger-200'
                          : 'bg-primary-100 text-primary-700 border-primary-200'
                        : 'bg-white text-warm-500 border-warm-200 hover:border-warm-300 hover:text-warm-700'
                    }`}>
                    <span className="flex items-center justify-between gap-2">
                      <span>{l}</span>
                      <span className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                        statusFilter === k
                          ? 'bg-white/70'
                          : 'bg-warm-100 text-warm-600'
                      }`}>
                        {statusCounts[k]}
                      </span>
                    </span>
                  </button>
                ))}
              </div>

              {showAddOrder && editable && (
                <div className="mt-3 rounded-2xl border border-primary-100 bg-white p-3 space-y-3 shadow-sm">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-primary-700">
                    {t('desp.validar.destino.addManualOrder')}
                  </p>

                  <ScanInputBar
                    inputRef={lookupRef}
                    onSubmit={handleLookup}
                    placeholder={t('desp.validar.orden.scanPlaceholderLookup')}
                    buttonLabel={t('desp.validar.orden.buscar')}
                    disabled={lookupLoading || addingOrder}
                  />

                  {lookupResult && (
                    <div className="rounded-xl border border-primary-100 bg-primary-50/60 px-3 py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-mono text-xs font-bold text-primary-700 break-all">{lookupResult.outboundOrderNo}</p>
                          <p className="text-[11px] text-warm-600 break-words">{getDestinoName(lookupResult) || 'Sin destino'}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-[10px] uppercase tracking-wide text-warm-400">Esperadas</p>
                          <p className="text-sm font-bold text-warm-800">{lookupResult.outboundBoxCount ?? '—'}</p>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2">
                    <input
                      value={addForm.outbound_order_no}
                      onChange={(event) => setAddForm((prev) => ({ ...prev, outbound_order_no: event.target.value }))}
                      className="input-field w-full text-sm font-mono"
                      placeholder="No. orden"
                    />
                    <input
                      value={addForm.destinatario}
                      onChange={(event) => setAddForm((prev) => ({ ...prev, destinatario: event.target.value }))}
                      className="input-field w-full text-sm"
                      placeholder="Destino"
                    />
                    <input
                      type="number"
                      min="1"
                      value={addForm.bultos_esperados ?? addForm.bultos}
                      onChange={(event) => setAddForm((prev) => ({ ...prev, bultos: event.target.value, bultos_esperados: parseInt(event.target.value, 10) || null }))}
                      className="input-field w-full text-sm"
                      placeholder="Bultos esperados"
                    />
                  </div>

                  {isDuplicateInFolio && (
                    <div className="rounded-xl border border-danger-200 bg-danger-50 px-3 py-2 text-[11px] text-danger-700">
                      Esta orden ya está cargada en este folio.
                    </div>
                  )}

                  {primaryDestinatario && addForm.destinatario && addForm.destinatario !== primaryDestinatario && (
                    <div className="rounded-xl border border-warning-200 bg-warning-50 px-3 py-2 text-[11px] text-warning-700">
                      Destino del folio: <span className="font-semibold">{primaryDestinatario}</span>. Esta orden trae: <span className="font-semibold">{addForm.destinatario}</span>.
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <button type="button" onClick={closeAddOrder} disabled={addingOrder} className="btn-secondary text-xs">
                      {t('common.cancel')}
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmAddOrder}
                      disabled={addingOrder || isDuplicateInFolio || !addForm.outbound_order_no.trim() || !(parseInt(addForm.bultos_esperados ?? addForm.bultos, 10) > 0)}
                      className="btn-primary text-xs flex items-center gap-1.5"
                    >
                      {addingOrder && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Agregar al folio
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Panel body: order cards */}
            <div className="flex-1 overflow-y-auto p-3 bg-warm-50/55">
              {filteredOrders.length === 0 ? (
                <div className="py-9 text-center text-sm text-warm-400">
                  {searchQuery || statusFilter !== 'all'
                    ? 'Sin resultados'
                    : t('desp.validar.destino.sinOrdenes')}
                </div>
              ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {filteredOrders.map(order => {
                const validadas = validatedCountByOrderNo[order.outbound_order_no] || 0
                const meta = orderMetaByNo.get(order.outbound_order_no) || {}
                const esperadas = getOrderExpectedCount(order)
                const pct = esperadas > 0 ? Math.min(100, Math.round((validadas / esperadas) * 100)) : null
                const enrich = meta
                const complete = esperadas > 0 && validadas >= esperadas
                const needsRelabelFlag = orderNeedsRelabel(meta)
                // Relabel is an order-level requirement (one old->new pair per the WMS
                // remark, not one per physical box) — done once ANY box on the order
                // confirms it, same as the SKU chip below.
                const relabelDone = needsRelabelFlag && scans.some(s => (
                  (s.matched_order_no === order.outbound_order_no || s.folio_order_id === order.id) && s.reetiquetado
                ))
                const needsProductLabel = orderNeedsProductLabel(meta)
                const skuSatisfied = needsProductLabel && scans.some(s => (
                  (s.matched_order_no === order.outbound_order_no || s.folio_order_id === order.id)
                  && (s.sku_valor || s.es_sku)
                ))

                return (
                  <div key={order.id} className={`relative p-3.5 rounded-2xl border transition-all shadow-[0_10px_24px_-18px_rgba(15,23,42,0.28)] ${
                    complete
                      ? 'border-success-200 bg-gradient-to-br from-success-50/60 via-white to-white'
                      : 'border-warm-200/90 bg-white hover:border-primary-100 hover:shadow-[0_14px_28px_-18px_rgba(37,99,235,0.3)]'
                  }`}>
                    {Number(order.surtido_validadas) > 0 && (
                      <button
                        type="button"
                        onClick={(event) => { event.stopPropagation(); setSurtidoObc(order.outbound_order_no) }}
                        title={t('desp.surtidoVal.open')}
                        aria-label={`${t('desp.surtidoVal.open')} ${order.outbound_order_no}`}
                        className="absolute right-2 top-2.5 p-0.5 text-warm-300 transition-colors hover:text-primary-600"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    )}
                    {/* OBC — full code, own row */}
                    <button
                      type="button"
                      onClick={async (event) => {
                        event.stopPropagation()
                        try {
                          await navigator.clipboard.writeText(String(order.outbound_order_no))
                          addToast('Orden copiada', 'success')
                        } catch {}
                      }}
                      title="Copiar orden"
                      className="group flex w-full items-start gap-2 text-left mb-1.5 pr-6"
                    >
                      <span className="min-w-0 flex-1 font-mono text-[12.5px] font-black leading-snug text-primary-700 break-all">
                        {order.outbound_order_no}
                      </span>
                      <span className="shrink-0 mt-0.5 rounded p-0.5 text-warm-300 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-warm-100 hover:text-primary-600">
                        <Copy className="h-3 w-3" />
                      </span>
                    </button>

                    {/* Destinatario + counter chip */}
                    <div className="flex items-start justify-between gap-2 mb-2.5">
                      {order.destinatario ? (
                        <p className="min-w-0 flex-1 text-[11px] leading-[1.1rem] text-warm-500 font-medium break-words">
                          {order.destinatario}
                        </p>
                      ) : <span />}
                      <div className="shrink-0 flex items-center gap-1">
                        {needsRelabelFlag && (
                          <span
                            title={relabelDone ? t('desp.validar.destino.etiquetadoCompleto') : t('desp.validar.destino.requiereEtiquetado')}
                            className={`inline-flex h-5 w-5 items-center justify-center rounded-full ${
                              relabelDone ? 'bg-success-100 text-success-700' : 'bg-warm-100 text-warm-400'
                            }`}
                          >
                            <Tag className="h-3 w-3" />
                          </span>
                        )}
                        <EtiquetadoChip compact va={vaStatus[order.outbound_order_no]} meta={meta} />
                        {needsProductLabel && (
                          <span
                            title={skuSatisfied ? t('desp.validar.destino.skuValidado') : t('desp.validar.destino.requiereSku')}
                            className={`inline-flex h-5 w-5 items-center justify-center rounded-full ${
                              skuSatisfied ? 'bg-success-100 text-success-700' : 'bg-warm-100 text-warm-400'
                            }`}
                          >
                            <Barcode className="h-3 w-3" />
                          </span>
                        )}
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-black tabular-nums ${
                          complete ? 'bg-success-100 text-success-700' : 'bg-warm-100 text-warm-600'
                        }`}>
                          {complete && <CheckCircle2 className="w-3.5 h-3.5" />}
                          {validadas}/{esperadas || '?'}
                        </span>
                      </div>
                    </div>

                    {/* Tracking + Reference — stacked rows, full width */}
                    <div className="flex flex-col gap-1.5 mb-2.5">
                      {enrich?.logisticsTrackNo ? (
                        <CopyMetaPill value={enrich.logisticsTrackNo} tone="primary" />
                      ) : (
                        <span className="text-[10px] text-warm-300 italic">{t('desp.validar.destino.sinTracking')}</span>
                      )}
                      {enrich?.thirdOrderNo && (
                        <CopyMetaPill label="Ref:" value={enrich.thirdOrderNo} tone="warm" />
                      )}
                    </div>

                    {/* Progress bar */}
                    {pct !== null && (
                      <div className="w-full h-1.5 bg-warm-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${complete ? 'bg-success-500' : 'bg-primary-500'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}

                    {/* Bottom row: progress readout (left) + delete (right) */}
                    <div className="flex items-center justify-between mt-1">
                      <div className="flex items-center gap-2">
                        {pct !== null && !complete && (
                          <>
                            <span className="text-[10px] text-warm-400">{pct}%</span>
                            <span className="text-[10px] text-danger-500">{Math.max(0, esperadas - validadas)} pend.</span>
                          </>
                        )}
                      </div>
                      {canUpdate && isActive && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            guarded.openRemoveOrder(order)
                          }}
                          title={t('desp.validar.destino.removeOrderTooltip')}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-danger-100 bg-white text-danger-500 transition-colors hover:bg-danger-50 hover:text-danger-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
              </div>
              )}
            </div>
        </div>
        )}
      </div>

      {/* ── Remove order from destination modal ── */}
      <Modal
        isOpen={removeOrderModal.open}
        onClose={() => {
          if (removingDestinationOrder) return
          setRemoveOrderModal({ open: false, order: null })
          setTimeout(() => focusScan(), 80)
        }}
        title={t('desp.validar.destino.removeOrderTitle')}
        icon={Trash2}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setRemoveOrderModal({ open: false, order: null })
                setTimeout(() => focusScan(), 80)
              }}
              disabled={removingDestinationOrder}
              className="btn-secondary text-sm"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={submitRemoveOrder}
              disabled={!removeOrderModal.order?.id || removingDestinationOrder}
              className="btn-danger text-sm flex items-center gap-1.5 disabled:opacity-50"
            >
              {removingDestinationOrder && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t('desp.validar.destino.removeOrderConfirm')}
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-warm-700">
            {t('desp.validar.destino.removeOrderBody')}
          </p>
          <div className="rounded-xl border border-danger-100 bg-danger-50 px-3 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-danger-500">
              {t('desp.validar.orden.col.orden')}
            </p>
            <p className="font-mono text-sm font-bold text-danger-800 break-all">
              {removeOrderModal.order?.outbound_order_no || '—'}
            </p>
            <p className="mt-1 text-xs text-danger-700">
              {t('desp.validar.destino.removeOrderScans').replace('{count}', String(removeOrderScansCount))}
            </p>
          </div>
        </div>
      </Modal>

      {/* ── Blocking error modal ── */}
      <Modal
        isOpen={!!errorModal}
        onClose={closeErrorModal}
        title={
          errorModal?.type === 'duplicate' ? t('desp.validar.destino.codDuplicado')
          : errorModal?.type === 'cross_folio' ? t('desp.validar.destino.codOtroFolio')
          : t('desp.validar.destino.codNoReconocido')
        }
        icon={errorModal?.type === 'nomatch' ? XCircle : AlertCircle}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            {errorModal?.type === 'nomatch' && errorModal?.allowForce && editable && (
              <button
                type="button"
                onClick={() => openForceModal(errorModal.code)}
                className="btn-danger text-sm"
              >
                {t('desp.validar.destino.forceOpen')}
              </button>
            )}
            <button onClick={closeErrorModal} className="btn-primary text-sm">
              {t('desp.validar.destino.entendido')}
            </button>
          </div>
        }
      >
        <p className="text-sm text-warm-700">
          {errorModal?.type === 'nomatch'
            ? (
              errorModal.message
                ? <>{errorModal.message}</>
                : <>{t('desp.validar.destino.codNoMatchPre')}<span className="font-mono font-semibold">{errorModal.code}</span>{t('desp.validar.destino.codNoMatchPost')}</>
            )
            : errorModal?.type === 'duplicate' && errorModal?.code
            ? <>{t('desp.validar.destino.codDupLocalPre')}<span className="font-mono font-semibold">{errorModal.code}</span>{t('desp.validar.destino.codDupLocalPost')}</>
            : errorModal?.message}
        </p>
        {errorModal?.type === 'cross_folio' && (
          <p className="text-xs text-warm-500 mt-2">
            {t('desp.validar.destino.folioLabel')}: <span className="font-mono font-semibold">{errorModal?.folio_numero}</span>
          </p>
        )}
      </Modal>

      {/* ── Move scan to tarima modal ── */}
      <Modal
        isOpen={moveModal.open}
        onClose={() => setMoveModal({ open: false, scan: null, target: '' })}
        title={t('desp.validar.destino.moverTarima')}
        icon={MoveRight}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setMoveModal({ open: false, scan: null, target: '' })}
              className="btn-secondary text-sm"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={submitMoveScan}
              disabled={!moveModal.target.trim() || movingScan}
              className="btn-primary text-sm flex items-center gap-1.5 disabled:opacity-50"
            >
              {movingScan && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t('desp.validar.destino.confirmarMover')}
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="rounded-xl border border-warm-100 bg-warm-50 px-3 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-warm-400">
              {t('desp.validar.destino.codigoEscaneado')}
            </p>
            <p className="font-mono text-sm font-bold text-warm-800 break-all">{moveModal.scan?.codigo_caja}</p>
            <p className="mt-1 text-xs text-warm-500">
              {t('desp.validar.destino.tarimaActual')}: <span className="font-mono font-semibold">{moveModal.scan?.tarima_ref || 'Sin tarima'}</span>
            </p>
          </div>

          {tarimaSummary.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {tarimaSummary.map(({ tarima, count }) => (
                <button
                  key={`move-${tarima}`}
                  type="button"
                  onClick={() => setMoveModal(prev => ({ ...prev, target: tarima }))}
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
                    normalizeTarimaRef(moveModal.target) === tarima
                      ? 'border-primary-300 bg-primary-100 text-primary-700'
                      : 'border-warm-200 bg-white text-warm-600 hover:border-primary-200 hover:text-primary-600'
                  }`}
                >
                  {tarima}
                  <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[11px] tabular-nums">{count}</span>
                </button>
              ))}
            </div>
          )}

          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-warm-600">
              {t('desp.validar.destino.tarimaDestino')}
            </span>
            <input
              type="text"
              value={moveModal.target}
              onChange={e => setMoveModal(prev => ({ ...prev, target: e.target.value }))}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitMoveScan()
                }
              }}
              placeholder="T02"
              className="w-full rounded-xl border border-warm-200 px-3 py-2 text-sm font-mono uppercase outline-none focus:border-primary-300 focus:ring-2 focus:ring-primary-100"
              autoComplete="off"
              autoFocus
            />
          </label>
        </div>
      </Modal>

      {/* ── Over-limit forced box confirmation ── */}
      <Modal
        isOpen={overLimitModal.open}
        onClose={() => {
          setOverLimitModal({ open: false, payload: null, scanned: 0, expected: 0 })
          setTimeout(() => focusScan(), 100)
        }}
        title={t('desp.validar.destino.overLimitTitle')}
        icon={AlertCircle}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setOverLimitModal({ open: false, payload: null, scanned: 0, expected: 0 })
                setTimeout(() => focusScan(), 100)
              }}
              className="btn-secondary text-sm"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={submitOverLimitScan}
              className="btn-danger text-sm"
            >
              {t('desp.validar.destino.overLimitConfirm')}
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-warm-700">
            {t('desp.validar.destino.overLimitBody')
              .replace('{orden}', overLimitModal.payload?.matched_order_no || '—')
              .replace('{scanned}', String(overLimitModal.scanned))
              .replace('{expected}', String(overLimitModal.expected))}
          </p>
          <div className="rounded-xl border border-danger-100 bg-danger-50 px-3 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-danger-500">
              {t('desp.validar.destino.codigoEscaneado')}
            </p>
            <p className="font-mono text-sm font-bold text-danger-800 break-all">
              {overLimitModal.payload?.codigo_caja}
            </p>
          </div>
          <p className="text-xs text-warm-500">
            {t('desp.validar.destino.overLimitWarning')}
          </p>
        </div>
      </Modal>

      {/* ── Force scan assignment modal ── */}
      <Modal
        isOpen={forceModal.open}
        onClose={closeForceModal}
        title={t('desp.validar.destino.forceTitle')}
        icon={AlertCircle}
        size="sm"
        footer={
          <div className="flex justify-between gap-2">
            <button type="button" onClick={closeForceModal} className="btn-secondary text-sm">
              {t('common.cancel')}
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={submitForceScanNoOrder}
                className="btn-secondary text-sm border-amber-300 text-amber-700 hover:bg-amber-50"
                title="Ingresar sin vincular a ninguna orden — requiere conciliación manual"
              >
                Sin orden
              </button>
              <button
                type="button"
                onClick={submitForceScan}
                disabled={!forceModal.orderNo.trim()}
                className="btn-danger text-sm disabled:opacity-50"
              >
                {t('desp.validar.destino.forceConfirm')}
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-warm-700">
            {t('desp.validar.destino.forceBody')}
          </p>
          <div className="rounded-xl border border-danger-100 bg-danger-50 px-3 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-danger-500">
              {t('desp.validar.destino.codigoEscaneado')}
            </p>
            <p className="font-mono text-sm font-bold text-danger-800 break-all">{forceModal.code}</p>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-warm-600">
              {t('desp.validar.destino.forceOrderLabel')}
            </span>
            <input
              type="text"
              value={forceModal.orderNo}
              onChange={e => setForceModal(prev => ({ ...prev, orderNo: e.target.value }))}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitForceScan()
                }
              }}
              placeholder={t('desp.validar.destino.forceOrderPlaceholder')}
              className="w-full rounded-xl border border-warm-200 px-3 py-2 text-sm font-mono uppercase outline-none focus:border-danger-300 focus:ring-2 focus:ring-danger-100"
              autoComplete="off"
              autoFocus
            />
          </label>
          <p className="text-xs text-warm-500">
            {t('desp.validar.destino.forceWarning')}
          </p>
          <p className="text-xs text-amber-600 border border-amber-100 bg-amber-50 rounded-lg px-2.5 py-1.5">
            "Sin orden" ingresa el codigo al folio sin vincularlo a ninguna orden — requiere conciliacion manual posterior.
          </p>
        </div>
      </Modal>

      {/* ── Cerrar folio confirm modal ── */}
      <Modal
        isOpen={showConfirmCerrar}
        onClose={() => setShowConfirmCerrar(false)}
        title={t('desp.validar.cerrarFolioTitle')}
        icon={CheckCircle2}
        size="sm"
        footer={
          <div className="flex gap-2 justify-end">
            <button onClick={() => setShowConfirmCerrar(false)} className="btn-secondary text-sm">
              {t('common.back')}
            </button>
            <button onClick={() => guarded.cerrar()} disabled={cerrando}
              className="btn-success text-sm flex items-center gap-1.5">
              {cerrando && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t('desp.validar.confirmarCierre')}
            </button>
          </div>
        }
      >
        <p className="text-sm text-warm-700">
          {t('desp.validar.cerrarConfirmPre')} <span className="font-mono font-semibold">{folio?.folio_numero ?? folio?.folio}</span>{t('desp.validar.cerrarConfirmPost')}
        </p>
      </Modal>

      {/* ── Cancel confirm modal ── */}
      <Modal
        isOpen={showConfirmCancel}
        onClose={() => setShowConfirmCancel(false)}
        title={t('desp.validar.cancelarFolioTitle')}
        icon={AlertCircle}
        size="sm"
        footer={
          <div className="flex gap-2 justify-end">
            <button onClick={() => setShowConfirmCancel(false)} className="btn-secondary text-sm">
              {t('common.back')}
            </button>
            <button onClick={() => guarded.cancelar()} disabled={cancelando}
              className="btn-danger text-sm flex items-center gap-1.5">
              {cancelando && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t('desp.validar.confirmarCancelacion')}
            </button>
          </div>
        }
      >
        <p className="text-sm text-warm-700">{t('desp.validar.destino.cancelConfirm')}</p>
      </Modal>

      {surtidoObc && (() => {
        const surtidoOrder = orders.find(o => o.outbound_order_no === surtidoObc)
        const despachoCodes = scans
          .filter(s => !s.es_sku && (s.matched_order_no === surtidoObc || (surtidoOrder && s.folio_order_id === surtidoOrder.id)))
          .map(s => s.codigo_caja)
        return <SurtidoValidacionModal obc={surtidoObc} despachoCodes={despachoCodes} onClose={() => setSurtidoObc(null)} />
      })()}
    </div>
  )
}
