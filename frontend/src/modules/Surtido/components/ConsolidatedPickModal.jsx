import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Boxes, ChevronDown, Layers3, Loader2, Printer, SlidersHorizontal, Trash2, X } from 'lucide-react'
import Modal from '../../../core/components/common/Modal'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { getBoxStock } from '../../Inventario/services/inventarioService'
import { ensureOutboundReady } from '../../WmsHub/services/googleSheetsService'
import {
  getOutboundBatchByDate, getPickWaves, createPickWaves, assignPickWave, releasePickWave,
  getBoxLocations, bulkUpsertOrderTracking,
} from '../services/surtidoService'
import { buildWaves, findUnlocated, sanitizeWaveConfig, locationKey, DEFAULT_WAVE_CONFIG } from '../utils/waves'
import { buildWaveReportHtml, buildReviewReportHtml } from '../utils/waveReport'

const CONFIG_KEY = 'kirion_surtido_wave_config'
const FIELDS = ['minBoxesPerOrder', 'maxBoxesPerOrder', 'maxBoxesPerWave', 'maxOrdersPerWave']

function loadConfig() {
  try { return sanitizeWaveConfig(JSON.parse(localStorage.getItem(CONFIG_KEY)) || DEFAULT_WAVE_CONFIG) }
  catch { return DEFAULT_WAVE_CONFIG }
}

async function findLocations(codes) {
  const map = new Map()
  const stock = await getBoxStock()
  for (const item of stock?.data?.records || []) {
    const location = String(item.cellNo || '').trim()
    if (location && item.customizeBarcode) map.set(locationKey(item.customizeBarcode), location)
  }
  // Boxes missing from the inventory sheet: fall back to the latest internal inventory scan.
  const missing = codes.filter((code) => !map.has(locationKey(code)))
  // The endpoint takes at most 2000 codes per call.
  for (let i = 0; i < missing.length; i += 2000) {
    const chunk = missing.slice(i, i + 2000)
    const scanned = await getBoxLocations(chunk).catch(() => null)
    for (const code of chunk) {
      const location = scanned?.data?.[code.trim().toLowerCase()]
      if (location) map.set(locationKey(code), location)
    }
  }
  return map
}

const toReportWave = (wave) => ({
  waveNumber: wave.wave_number,
  destination: wave.destination,
  surtidorNombre: wave.surtidor_nombre,
  orders: wave.orders,
})

const boxCodes = (waves) => waves.flatMap((w) => w.orders.flatMap((o) => o.boxes))

function writeAndPrint(win, html) {
  win.document.write(html)
  win.document.close()
  win.focus()
  setTimeout(() => win.print(), 300)
}

const openPrintWindow = () => window.open('', '_blank', 'width=900,height=700')

/**
 * obcs: orders in the panel (selected, or everything that passes the filters).
 * trackingMap: current tracking per order, used to leave out orders already taken.
 */
export default function ConsolidatedPickModal({ obcs, trackingMap, surtidores, onClose }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [tab, setTab] = useState('create')
  const [config, setConfig] = useState(loadConfig)
  const [draftConfig, setDraftConfig] = useState(config)
  const [excluded, setExcluded] = useState(() => new Set())
  const [assignments, setAssignments] = useState({})
  const [openWave, setOpenWave] = useState(null)
  const [busy, setBusy] = useState(false)
  const [includeUnlocated, setIncludeUnlocated] = useState(false)
  const [showUnlocated, setShowUnlocated] = useState(false)
  const [reprintWarning, setReprintWarning] = useState(null)

  const ordersQuery = useQuery({
    queryKey: ['surtido-wave-orders'],
    queryFn: async () => {
      await ensureOutboundReady()
      return (await getOutboundBatchByDate('')).data.orders
    },
    staleTime: 0,
    gcTime: 0,
    networkMode: 'always',
  })
  const wavesQuery = useQuery({ queryKey: ['surtido-pick-waves'], queryFn: getPickWaves, retry: false })
  const savedWaves = wavesQuery.data?.data ?? []

  const eligible = useMemo(() => {
    const wanted = new Set(obcs)
    const blocked = new Set(savedWaves.flatMap((w) => w.orders.map((o) => o.obc)))
    for (const obc of wanted) {
      const tracking = trackingMap[obc]
      if (tracking && (tracking.surtidor_id || (tracking.status && tracking.status !== 'pending_assignment'))) blocked.add(obc)
    }
    return buildWaves((ordersQuery.data || []).filter((o) => wanted.has(o.outboundOrderNo)), config, blocked)
  }, [obcs, savedWaves, trackingMap, ordersQuery.data, config])

  const codes = useMemo(() => boxCodes(eligible.waves), [eligible])
  const locationsQuery = useQuery({
    queryKey: ['surtido-wave-locations', codes.join('|')],
    queryFn: () => findLocations(codes),
    enabled: codes.length > 0,
    staleTime: 60_000,
    gcTime: 0,
  })
  const unlocated = useMemo(
    () => (locationsQuery.data ? findUnlocated(eligible.waves, locationsQuery.data) : []),
    [eligible, locationsQuery.data]
  )
  // Orders without location are set aside unless the operator confirms them.
  const preview = useMemo(() => {
    if (includeUnlocated || unlocated.length === 0) return eligible
    const aside = new Set(unlocated.map((o) => o.obc))
    const orders = eligible.waves.flatMap((w) => w.orders.map((o) => ({
      outboundOrderNo: o.obc, receiverName: o.destination, packageList: o.boxes.map((code) => ({ customizeCode: code })),
    })))
    return { ...buildWaves(orders.filter((o) => !aside.has(o.outboundOrderNo)), config), skipped: eligible.skipped }
  }, [eligible, unlocated, includeUnlocated, config])

  const chosen = preview.waves.filter((w) => !excluded.has(w.key))
  const pendingOrders = preview.waves.filter((w) => excluded.has(w.key)).reduce((n, w) => n + w.orders.length, 0)
  const nameOf = (id) => surtidores.find((s) => String(s.id) === String(id))?.nombre || null
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['surtido-pick-waves'] })
    qc.invalidateQueries({ queryKey: ['wms-order-tracking'] })
  }

  function applyConfig() {
    const next = sanitizeWaveConfig(draftConfig)
    setConfig(next)
    setDraftConfig(next)
    setExcluded(new Set())
    setAssignments({})
    setIncludeUnlocated(false)
    localStorage.setItem(CONFIG_KEY, JSON.stringify(next))
  }

  function toggleMix(mixDestinations) {
    const next = { ...config, mixDestinations }
    setConfig(next)
    setDraftConfig((draft) => ({ ...draft, mixDestinations }))
    setExcluded(new Set())
    setAssignments({})
    localStorage.setItem(CONFIG_KEY, JSON.stringify(next))
  }

  // The print window must open inside the click, before any await, or the browser blocks it.
  // Without `confirmed`, a wave with boxes lacking location is not printed: it asks first.
  async function printWaves(waves, { win = openPrintWindow(), confirmed = false, waveId = null } = {}) {
    if (!win) return toast.error(t('surtido.ola.popup'))
    try {
      const locations = await findLocations(boxCodes(waves))
      const missing = findUnlocated(waves, locations)
      if (missing.length && !confirmed) {
        win.close()
        return setReprintWarning({ waveId, count: missing.length })
      }
      setReprintWarning(null)
      writeAndPrint(win, buildWaveReportHtml(waves, locations))
    } catch {
      win.close()
      toast.error(t('surtido.ola.printError'))
    }
    return null
  }

  function printReview() {
    const win = openPrintWindow()
    if (!win) return toast.error(t('surtido.ola.popup'))
    return writeAndPrint(win, buildReviewReportHtml(unlocated))
  }

  async function assign(wave, surtidorId) {
    const ids = wave.orders.map((o) => o.obc)
    await bulkUpsertOrderTracking({
      obcs: ids, surtidor_id: surtidorId, ...(surtidorId ? {} : { status: 'pending_assignment' }),
    })
    await assignPickWave(wave.id, surtidorId)
  }

  async function createAndPrint() {
    const win = openPrintWindow()
    setBusy(true)
    try {
      const created = (await createPickWaves(chosen.map(({ destination, orders }) => ({ destination, orders })))).data
      const printable = []
      let assignFailed = false
      for (const [i, wave] of created.entries()) {
        const surtidorId = Number(assignments[chosen[i].key]) || null
        let surtidorNombre = null
        if (surtidorId) {
          try { await assign(wave, surtidorId); surtidorNombre = nameOf(surtidorId) }
          catch { assignFailed = true }
        }
        printable.push(toReportWave({ ...wave, surtidor_nombre: surtidorNombre }))
      }
      if (assignFailed) toast.error(t('surtido.ola.assignError'))
      else toast.success(t('surtido.ola.created').replace('{n}', created.length))
      setTab('waves')
      // Anything without location here was already confirmed above.
      await printWaves(printable, { win, confirmed: true })
    } catch (err) {
      win?.close()
      toast.error(err?.response?.data?.error || t('surtido.ola.saveError'))
    } finally {
      setBusy(false)
      refresh()
    }
  }

  const change = useMutation({
    mutationFn: async ({ wave, surtidorId, release, obc }) => {
      if (!release) return assign(wave, surtidorId)
      await releasePickWave(wave.id, obc)
      // Only orders not yet in progress go back to the unassigned pool.
      const free = (obc ? [obc] : wave.orders.map((o) => o.obc))
        .filter((id) => (trackingMap[id]?.status || 'pending_assignment') === 'pending_assignment')
      if (free.length && wave.surtidor_id) {
        await bulkUpsertOrderTracking({ obcs: free, surtidor_id: null, status: 'pending_assignment' })
      }
      return null
    },
    onError: (err) => toast.error(err?.response?.data?.error || t('surtido.ola.saveError')),
    onSettled: refresh,
  })

  const surtidorSelect = (value, onChange) => (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} disabled={busy || change.isPending}
      onClick={(e) => e.stopPropagation()}
      className="h-8 max-w-[170px] rounded-lg border border-warm-200 bg-white px-2 text-xs text-warm-700">
      <option value="">{t('surtido.ola.unassigned')}</option>
      {surtidores.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
    </select>
  )

  const orderList = (wave, onRemove) => (
    <ul className="border-t border-warm-100 px-3 py-2 space-y-1 max-h-40 overflow-y-auto">
      {wave.orders.map((o, i) => (
        <li key={o.obc} className="flex items-center gap-2 text-[11px] text-warm-600">
          <span className="w-5 text-right font-bold">{i + 1}</span>
          <span className="font-mono flex-1 truncate">{o.obc}</span>
          <span>{o.boxes.length} {t('surtido.ola.boxes')}</span>
          {onRemove && (
            <button onClick={() => onRemove(o.obc)} disabled={change.isPending} title={t('surtido.ola.removeOrder')}
              aria-label={t('surtido.ola.removeOrder')} className="text-warm-400 hover:text-danger-600">
              <X size={12} />
            </button>
          )}
        </li>
      ))}
    </ul>
  )

  const waveHeader = (key, title, wave, children) => (
    <div className="flex items-center gap-2 px-3 py-2 flex-wrap">
      <button onClick={() => setOpenWave(openWave === key ? null : key)} className="flex items-center gap-2 flex-1 min-w-0 text-left">
        <ChevronDown size={13} className={`text-warm-400 transition-transform ${openWave === key ? 'rotate-180' : ''}`} />
        <span className="text-xs font-bold text-warm-800 truncate">{title}</span>
        <span className="text-[11px] text-warm-500 shrink-0">
          {wave.orders.length} {t('surtido.ola.orders')} · {wave.orders.reduce((n, o) => n + o.boxes.length, 0)} {t('surtido.ola.boxes')}
        </span>
      </button>
      {children}
    </div>
  )

  return (
    <Modal isOpen onClose={busy ? undefined : onClose} title={t('surtido.ola.title')} icon={Layers3} size="lg">
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-warm-100 p-1">
          {['create', 'waves'].map((key) => (
            <button key={key} onClick={() => setTab(key)}
              className={`rounded-lg py-1.5 text-xs font-semibold ${tab === key ? 'bg-white text-primary-700 shadow-sm' : 'text-warm-500'}`}>
              {t(`surtido.ola.tab.${key}`)}{key === 'waves' && savedWaves.length > 0 ? ` (${savedWaves.length})` : ''}
            </button>
          ))}
        </div>

        {wavesQuery.isError && (
          <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">
            {wavesQuery.error?.response?.data?.error || t('surtido.ola.loadError')}
          </p>
        )}

        {tab === 'create' && (
          <>
            <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
              <p className="mb-3 flex items-center gap-1.5 text-sm font-bold text-warm-800"><SlidersHorizontal size={14} />{t('surtido.ola.config')}</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {FIELDS.map((field) => (
                  <label key={field} className="block">
                    <span className="mb-1 block text-[10px] font-bold uppercase text-warm-500">{t(`surtido.ola.${field}`)}</span>
                    <input type="number" min={1} value={draftConfig[field]}
                      onChange={(e) => setDraftConfig({ ...draftConfig, [field]: e.target.value })}
                      className="h-10 w-full rounded-xl border border-amber-200 bg-white px-3 font-mono text-sm font-bold text-warm-800 outline-none focus:border-amber-400" />
                  </label>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-warm-700 cursor-pointer">
                  <input type="checkbox" checked={config.mixDestinations} onChange={(e) => toggleMix(e.target.checked)} />
                  {t('surtido.ola.mixDestinations')}
                </label>
                <button className="btn-secondary text-xs shrink-0" onClick={applyConfig}>{t('surtido.ola.apply')}</button>
              </div>
            </div>

            {ordersQuery.isLoading || wavesQuery.isLoading || locationsQuery.isLoading ? (
              <p className="flex items-center justify-center gap-2 py-6 text-xs text-warm-500"><Loader2 size={14} className="animate-spin" />{t('surtido.ola.loading')}</p>
            ) : ordersQuery.isError || locationsQuery.isError ? (
              <p className="py-4 text-center text-xs text-danger-700">{t('surtido.ola.loadError')}</p>
            ) : (
              <>
                <p className="text-xs text-warm-600">
                  {t('surtido.ola.summary').replace('{filtered}', obcs.length).replace('{waves}', preview.waves.length)
                    .replace('{size}', preview.skipped.size).replace('{blocked}', preview.skipped.blocked)}
                </p>
                {unlocated.length > 0 && (
                  <div className="rounded-xl border border-danger-200 bg-danger-50 px-3 py-2.5 space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="flex-1 text-xs font-bold text-danger-700">
                        {t(includeUnlocated ? 'surtido.ola.unlocatedIncluded' : 'surtido.ola.unlocatedAside').replace('{n}', unlocated.length)}
                      </p>
                      <button className="text-xs font-semibold text-danger-700 underline" onClick={() => setShowUnlocated((v) => !v)}>{t('surtido.ola.review')}</button>
                      <button className="inline-flex items-center gap-1 text-xs font-semibold text-danger-700 underline" onClick={printReview}>
                        <Printer size={12} />{t('surtido.ola.printReview')}
                      </button>
                    </div>
                    {showUnlocated && (
                      <ul className="max-h-28 overflow-y-auto space-y-0.5 font-mono text-[11px] text-warm-600">
                        {unlocated.map((o) => <li key={o.obc}>{o.obc} · {o.missing.join(', ')}</li>)}
                      </ul>
                    )}
                    <label className="flex items-center gap-2 text-[11px] text-warm-700">
                      <input type="checkbox" checked={includeUnlocated}
                        onChange={(e) => { setIncludeUnlocated(e.target.checked); setExcluded(new Set()); setAssignments({}) }} />
                      {t('surtido.ola.confirmUnlocated')}
                    </label>
                  </div>
                )}
                {pendingOrders > 0 && <p className="text-xs font-semibold text-warning-600">{t('surtido.ola.pending').replace('{n}', pendingOrders)}</p>}
                <div className="max-h-72 space-y-2 overflow-y-auto">
                  {preview.waves.map((wave, i) => (
                    <div key={wave.key} className="rounded-xl border border-warm-200">
                      {waveHeader(wave.key, `${i + 1}. ${wave.destination}`, wave, (
                        <>
                          {surtidorSelect(assignments[wave.key], (v) => setAssignments({ ...assignments, [wave.key]: v }))}
                          <input type="checkbox" checked={!excluded.has(wave.key)} aria-label={t('surtido.ola.include')} title={t('surtido.ola.include')}
                            onChange={() => setExcluded((prev) => { const next = new Set(prev); if (!next.delete(wave.key)) next.add(wave.key); return next })} />
                        </>
                      ))}
                      {openWave === wave.key && orderList(wave)}
                    </div>
                  ))}
                </div>
                <button className="btn-primary flex w-full items-center justify-center gap-2 disabled:opacity-40"
                  disabled={busy || chosen.length === 0 || wavesQuery.isError} onClick={createAndPrint}>
                  {busy ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />}
                  {t('surtido.ola.createPrint').replace('{n}', chosen.length)}
                </button>
              </>
            )}
          </>
        )}

        {tab === 'waves' && (
          <div className="max-h-96 space-y-2 overflow-y-auto">
            {savedWaves.length === 0 && (
              <p className="flex flex-col items-center gap-2 py-6 text-xs text-warm-400"><Boxes size={20} />{t('surtido.ola.empty')}</p>
            )}
            {savedWaves.map((wave) => (
              <div key={wave.id} className="rounded-xl border border-warm-200">
                {waveHeader(wave.id, `${wave.wave_number} · ${wave.destination}`, wave, (
                  <>
                    {surtidorSelect(wave.surtidor_id, (v) => change.mutate({ wave, surtidorId: Number(v) || null }))}
                    <button onClick={() => printWaves([toReportWave(wave)], { waveId: wave.id })} title={t('surtido.ola.reprint')} aria-label={t('surtido.ola.reprint')}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-warm-200 text-warm-600 hover:text-primary-600">
                      <Printer size={13} />
                    </button>
                    <button onClick={() => window.confirm(t('surtido.ola.confirmCancel')) && change.mutate({ wave, release: true })}
                      disabled={change.isPending} title={t('surtido.ola.cancel')} aria-label={t('surtido.ola.cancel')}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg bg-danger-50 text-danger-600 hover:bg-danger-100">
                      <Trash2 size={13} />
                    </button>
                  </>
                ))}
                {reprintWarning?.waveId === wave.id && (
                  <div className="flex items-center gap-2 flex-wrap border-t border-danger-200 bg-danger-50 px-3 py-2">
                    <p className="flex-1 text-xs font-semibold text-danger-700">{t('surtido.ola.reprintUnlocated').replace('{n}', reprintWarning.count)}</p>
                    <button className="btn-ghost text-xs" onClick={() => setReprintWarning(null)}>{t('common.cancel')}</button>
                    <button className="rounded-lg bg-danger-600 px-3 py-1.5 text-xs font-semibold text-white"
                      onClick={() => printWaves([toReportWave(wave)], { confirmed: true })}>{t('surtido.ola.printAnyway')}</button>
                  </div>
                )}
                {openWave === wave.id && orderList(wave, (obc) => change.mutate({ wave, release: true, obc }))}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
