import { useState, useCallback, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Plus, X, ScanBarcode, List, MapPin, Layers, Menu } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import { useToastStore } from '../../../core/stores/toastStore'
import { useAuthStore } from '../../../core/stores/authStore'
import { useI18nStore } from '../../../core/stores/i18nStore'
import UserMenu from '../../../core/components/layout/UserMenu'
import OfflineToggleButton from '../../../core/components/common/OfflineToggleButton'
import { useNavStore } from '../../../core/stores/navStore'
import FolioTypeModal from '../components/FolioTypeModal'
import ValidarPorOrden from '../components/ValidarPorOrden'
import ValidarPorDestino from '../components/ValidarPorDestino'
import { pruneOrderSnapshots } from '../../../core/services/pruneOrderSnapshots'
import RejectedFolioPanel from '../components/RejectedFolioPanel'
import { createFolio, getConductores, getUnidades, getOutboundList } from '../services/despachoService'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { applyFolioRemap, applyFolioRemaps, isOfflineFolioId, isRejectedFolio } from '../utils/offlineFolio'

const TABS_KEY = 'kirion_despacho_tabs'
const ACTIVE_TAB_KEY = 'kirion_despacho_active_tab'
const MAX_TABS = 3

function genId() { return Math.random().toString(36).slice(2, 9) }

function TabBar({ tabs, activeTabId, onSelect, onClose, onAdd, canAdd, t }) {
  return (
    <div className="flex h-full min-w-max items-end gap-1.5 overflow-x-auto overflow-y-hidden scrollbar-hide pr-1 pb-1 whitespace-nowrap">
      {tabs.map(tab => {
        const isActive = tab.id === activeTabId
        const dotColor = tab.tipo === 'por_destino' ? 'bg-accent-400' : 'bg-primary-400'
        return (
          <div key={tab.id} className="relative shrink-0">
            <button
              onClick={() => onSelect(tab.id)}
              className={`relative flex min-h-10 items-center gap-2 pl-3 pr-7 py-2 rounded-t-xl text-sm font-semibold transition-all border-2 border-b-0 ${
                isActive
                  ? 'bg-white border-warm-200 text-warm-800 shadow-sm -mb-px z-10'
                  : 'bg-warm-50 border-transparent text-warm-500 hover:text-warm-700 hover:bg-warm-100'
              }`}>
              <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotColor}`} />
              <span className="max-w-[120px] truncate text-xs">{tab.label}</span>
            </button>
            {tabs.length > 1 && (
              <button
                onClick={e => { e.stopPropagation(); onClose(tab.id) }}
                className={`absolute top-1 right-0.5 z-20 rounded-full flex items-center justify-center transition-all shadow-sm ${
                  isActive
                    ? 'w-6 h-6 opacity-80 hover:opacity-100 bg-warm-200 text-warm-700 hover:bg-danger-100 hover:text-danger-600'
                    : 'w-5 h-5 opacity-50 hover:opacity-100 bg-warm-200 text-warm-500 hover:bg-danger-100 hover:text-danger-600'
                }`}>
                <X size={isActive ? 14 : 12} />
              </button>
            )}
          </div>
        )
      })}
      {canAdd && tabs.length < MAX_TABS && (
        <button
          onClick={onAdd}
          className="flex items-center gap-1.5 px-3 py-2 rounded-t-xl text-xs font-semibold border-2 border-transparent text-success-600 bg-success-50 hover:bg-success-100 transition-all shrink-0"
          title={t('desp.validar.startNewValidation')}>
          <Plus size={14} />
          <span className="hidden sm:inline">{t('desp.validar.nuevaSesion')}</span>
        </button>
      )}
    </div>
  )
}

// Phones and PDAs have no room for the desktop tab strip: sessions move into a
// bottom sheet reachable from the compact bar under the header.
function MobileSessionPicker({ tabs, activeTabId, onSelect, onClose, onCloseTab, t }) {
  return (
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        className="md:hidden fixed inset-0 z-40 bg-black/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', damping: 30, stiffness: 300 }}
        className="md:hidden fixed inset-x-0 bottom-0 z-50 flex max-h-[70vh] flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        <div className="flex items-center gap-2 border-b border-warm-100 px-4 py-3">
          <Layers className="h-4 w-4 shrink-0 text-primary-500" />
          <p className="flex-1 text-sm font-bold text-warm-800">{t('desp.validar.mobile.sesionesTitle')}</p>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-warm-200 text-warm-500 active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          <div className="space-y-2">
            {tabs.map(tab => {
              const isActive = tab.id === activeTabId
              return (
                <div
                  key={tab.id}
                  className={`flex items-center gap-2 rounded-2xl border px-3 py-2.5 transition-colors ${
                    isActive ? 'border-primary-300 bg-primary-50' : 'border-warm-200 bg-white'
                  }`}
                >
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${tab.tipo === 'por_destino' ? 'bg-accent-400' : 'bg-primary-400'}`} />
                  <button
                    type="button"
                    onClick={() => { onSelect(tab.id); onClose() }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate font-mono text-sm font-bold text-warm-800">{tab.label}</span>
                    <span className="text-[11px] text-warm-500">
                      {tab.tipo === 'por_destino'
                        ? t('desp.validar.tipo.porDestino.label')
                        : t('desp.validar.tipo.porOrden.label')}
                    </span>
                  </button>
                  {tabs.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onCloseTab(tab.id)}
                      aria-label={t('desp.validar.mobile.cerrarSesion')}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-warm-200 text-warm-500 active:scale-95"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </motion.div>
    </>
  )
}

export default function Validar() {
  // Old per-order snapshots (48 h) are pruned once per mount; failures are irrelevant.
  useEffect(() => { pruneOrderSnapshots().catch(() => {}) }, [])
  const { addToast } = useToastStore()
  const { t } = useI18nStore()
  const { canWrite } = useAuthStore()
  const canCreate = canWrite('despacho.folios')
  const { toggleNav } = useNavStore()
  const location = useLocation()

  const [tabs, setTabs] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(TABS_KEY) || 'null')
      // A folio created offline may have synced while this page was closed
      if (Array.isArray(saved) && saved.length > 0) return applyFolioRemaps(saved, useOfflineStore.getState().folioRemaps)
    } catch {}
    return []
  })

  const [activeTabId, setActiveTabId] = useState(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_TAB_KEY)
      if (saved && tabs.find(t => t.id === saved)) return saved
    } catch {}
    return tabs[0]?.id ?? null
  })

  const rejectedFolios = useOfflineStore((s) => s.rejectedFolios)
  const rejectionState = { rejectedFolios }
  const [showTypeModal, setShowTypeModal] = useState(false)
  const [mobilePickerOpen, setMobilePickerOpen] = useState(false)

  // Keep a ref of current tabs to avoid stale closures in the navigation effect
  const tabsRef = useRef(tabs)
  useEffect(() => { tabsRef.current = tabs }, [tabs])

  // Warm up the Google Sheets cache as soon as the module is opened
  useQuery({
    queryKey: ['despacho-outbound-list'],
    queryFn: getOutboundList,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    networkMode: 'always',
  })

  const { data: conductoresData } = useQuery({
    queryKey: ['despacho-conductores'],
    queryFn: getConductores,
    enabled: showTypeModal,
    staleTime: 10 * 60_000,
    retry: false,
    networkMode: 'always',
  })
  const { data: unidadesData } = useQuery({
    queryKey: ['despacho-unidades'],
    queryFn: getUnidades,
    enabled: showTypeModal,
    staleTime: 10 * 60_000,
    retry: false,
    networkMode: 'always',
  })
  const conductores = conductoresData?.conductores ?? []
  const unidades = unidadesData?.unidades ?? []

  const saveTabs = useCallback((next) => {
    setTabs(next)
    try { localStorage.setItem(TABS_KEY, JSON.stringify(next)) } catch {}
  }, [])

  const saveActiveTab = useCallback((id) => {
    setActiveTabId(id)
    try { localStorage.setItem(ACTIVE_TAB_KEY, id) } catch {}
  }, [])

  // A folio created offline got its real id on sync: point its tab at it
  useEffect(() => {
    const onRemap = (e) => {
      const { tempFolioId, folio } = e.detail || {}
      if (!tempFolioId || folio?.id == null) return
      const current = tabsRef.current
      const next = applyFolioRemap(current, { tempFolioId, folioId: folio.id, folio_numero: folio.folio_numero })
      if (next !== current) {
        tabsRef.current = next
        saveTabs(next)
      }
    }
    window.addEventListener('despacho:folio-remap', onRemap)
    return () => window.removeEventListener('despacho:folio-remap', onRemap)
  }, [saveTabs])

  // Pre-load a folio navigated from FolioDetalle → Validar button
  useEffect(() => {
    const s = location.state
    if (!s?.folioId) return
    window.history.replaceState({}, document.title)
    const currentTabs = tabsRef.current
    const existing = currentTabs.find(tab => tab.folioId === s.folioId)
    if (existing) {
      saveActiveTab(existing.id)
      return
    }
    if (currentTabs.length >= MAX_TABS) {
      addToast(`${t('desp.validar.maxSesiones')} ${MAX_TABS}`, 'warning')
      return
    }
    const newTab = { id: genId(), folioId: s.folioId, tipo: s.tipo, label: s.label }
    saveTabs([...currentTabs, newTab])
    saveActiveTab(newTab.id)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state])

  function closeTab(tabId) {
    const next = tabs.filter(t => t.id !== tabId)
    saveTabs(next)
    if (activeTabId === tabId) {
      saveActiveTab(next[next.length - 1]?.id ?? null)
    }
  }

  function openAdd() {
    if (tabs.length >= MAX_TABS) {
      addToast(`${t('desp.validar.maxSesiones')} ${MAX_TABS}`, 'warning')
      return
    }
    setShowTypeModal(true)
  }

  const { mutate: doCreate, isPending: isCreating } = useMutation({
    // Offline the service returns a temp folio and queues the create
    networkMode: 'always',
    mutationFn: async (payload) => {
      const created = await createFolio({
        tipo: payload.tipo,
        conductor_id: payload.conductor_id,
        unidad_id: payload.unidad_id,
        fecha_salida: payload.fecha_salida,
        destino: payload.destino ?? null,
        orders: payload.orders ?? [],
      })
      return created.folio
    },
    onSuccess: (folio) => {
      const newTab = {
        id: genId(),
        folioId: folio.id,
        tipo: folio.tipo,
        label: folio.folio_numero,
      }
      const next = [...tabs, newTab]
      saveTabs(next)
      saveActiveTab(newTab.id)
      setShowTypeModal(false)
      if (isOfflineFolioId(folio.id)) {
        addToast(t('desp.validar.folioOfflineCreado'), 'info')
      } else {
        addToast(t('desp.folio.created').replace('{folio}', String(folio.folio_numero)), 'success')
      }
    },
    onError: (err) => addToast(err?.response?.data?.error || 'Error creando folio', 'error'),
  })

  return (
    <div className="flex flex-col h-full bg-warm-50">
      {/* Page header */}
      <header className="bg-white/70 backdrop-blur-2xl border-b border-warm-100/40 px-4 sm:px-5 py-3 flex items-center gap-2 sm:gap-3 flex-nowrap shrink-0 sticky top-0 z-10 overflow-visible">
        <button
          onClick={toggleNav}
          className="md:hidden flex-shrink-0 w-9 h-9 flex items-center justify-center rounded-xl text-warm-500 hover:bg-warm-100 transition-colors"
          aria-label={t('common.openMenu')}
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2.5 shrink-0 min-w-0 max-w-[11rem] sm:max-w-[14rem] lg:max-w-none">
          <ScanBarcode className="w-5 h-5 text-primary-600 shrink-0" />
          <h1 className="text-base font-bold text-warm-800 truncate whitespace-nowrap">{t('desp.validar.title')}</h1>
        </div>

        <div className="flex-1 min-w-0 h-0 md:h-11 overflow-hidden">
          {tabs.length > 0 && (
            <TabBar
              tabs={tabs}
              activeTabId={activeTabId}
              onSelect={saveActiveTab}
              onClose={closeTab}
              onAdd={openAdd}
              canAdd={canCreate}
              t={t}
            />
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden xl:inline-flex shrink-0 items-center gap-2 rounded-full border border-warm-200 bg-white/80 px-3 py-1 text-[11px] font-semibold text-warm-500">
            <span className="inline-flex h-2 w-2 rounded-full bg-primary-500" />
            {tabs.length > 0 ? `${tabs.length}/${MAX_TABS} sesiones` : t('desp.validar.empty.modos')}
          </div>

          <OfflineToggleButton />

          <div className="shrink-0">
            <UserMenu compact />
          </div>
        </div>
      </header>

      {/* Mobile session bar — replaces the desktop tab strip on phones/PDAs */}
      {tabs.length > 0 && (
        <div className="md:hidden flex items-center gap-2 border-b border-warm-100 bg-white px-3 py-2.5 shrink-0">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${
            tabs.find(tab => tab.id === activeTabId)?.tipo === 'por_destino' ? 'bg-accent-400' : 'bg-primary-400'
          }`} />
          <span className="min-w-0 flex-1 truncate font-mono text-sm font-bold text-warm-800">
            {tabs.find(tab => tab.id === activeTabId)?.label ?? '—'}
          </span>
          {tabs.length > 1 && (
            <button
              type="button"
              onClick={() => setMobilePickerOpen(true)}
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-primary-200 bg-primary-50 px-2.5 py-1.5 text-xs font-semibold text-primary-700 active:scale-95"
            >
              <Layers size={12} /> {tabs.length}
            </button>
          )}
          {canCreate && tabs.length < MAX_TABS && (
            <button
              type="button"
              onClick={openAdd}
              aria-label={t('desp.validar.nuevaSesion')}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-success-200 bg-success-50 text-success-600 active:scale-95"
            >
              <Plus size={14} />
            </button>
          )}
        </div>
      )}

      <AnimatePresence>
        {mobilePickerOpen && (
          <MobileSessionPicker
            tabs={tabs}
            activeTabId={activeTabId}
            onSelect={saveActiveTab}
            onClose={() => setMobilePickerOpen(false)}
            onCloseTab={closeTab}
            t={t}
          />
        )}
      </AnimatePresence>

      {tabs.length === 0 ? (
        /* Empty state — matches Inventario Escaneo pattern */
        <div className="flex-1 overflow-y-auto p-6">
          <div className="max-w-2xl mx-auto">
            <motion.div
              className="text-center mb-8"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            >
              <motion.div
                className="w-24 h-24 rounded-3xl gradient-primary flex items-center justify-center mx-auto mb-6 shadow-glow-lg"
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ delay: 0.15, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
                whileHover={{ scale: 1.05, rotate: 3 }}
              >
                <ScanBarcode className="w-12 h-12 text-white" />
              </motion.div>
              <h2 className="text-2xl font-bold text-warm-800 mb-2">{t('desp.validar.empty.title')}</h2>
              <p className="text-sm text-warm-500 mb-8 leading-relaxed">
                {t('desp.validar.empty.desc')}
              </p>
              {canCreate && (
                <motion.button
                  onClick={openAdd}
                  className="btn-primary inline-flex items-center gap-2.5 px-8 py-3.5 text-base shadow-glow"
                  whileHover={{ scale: 1.03 }}
                  whileTap={{ scale: 0.97 }}
                >
                  <Plus className="w-5 h-5" />
                  {t('desp.validar.iniciarValidacion')}
                </motion.button>
              )}
            </motion.div>

            <motion.div
              className="card overflow-hidden"
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2, duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
            >
              <div className="px-5 py-4 border-b border-warm-100 flex items-center gap-2">
                <Layers size={14} className="text-primary-500 shrink-0" />
                <span className="text-sm font-semibold text-warm-700">{t('desp.validar.empty.modos')}</span>
              </div>
              <div className="divide-y divide-warm-100">
                <div className="px-5 py-3.5 flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-primary-100 flex items-center justify-center shrink-0 mt-0.5">
                    <List size={14} className="text-primary-600" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-warm-800">{t('desp.validar.tipo.porOrden.label')}</p>
                    <p className="text-xs text-warm-500 mt-0.5 leading-relaxed">{t('desp.validar.tipo.porOrden.desc')}</p>
                  </div>
                </div>
                <div className="px-5 py-3.5 flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-accent-100 flex items-center justify-center shrink-0 mt-0.5">
                    <MapPin size={14} className="text-accent-600" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-warm-800">{t('desp.validar.tipo.porDestino.label')}</p>
                    <p className="text-xs text-warm-500 mt-0.5 leading-relaxed">{t('desp.validar.tipo.porDestino.desc')}</p>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        </div>
      ) : (
        /* Tab layout */
        <div className="flex-1 min-h-0 overflow-hidden">
          {tabs.map(tab => (
            <div key={tab.id} className={tab.id === activeTabId ? 'h-full flex flex-col' : 'hidden'}>
              {isRejectedFolio(rejectionState, tab.folioId) ? (
                <RejectedFolioPanel folioId={tab.folioId} onClose={() => closeTab(tab.id)} />
              ) : tab.tipo === 'por_destino' ? (
                <ValidarPorDestino folioId={tab.folioId} />
              ) : (
                <div className="flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-4">
                  <ValidarPorOrden folioId={tab.folioId} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <FolioTypeModal
        isOpen={showTypeModal}
        onClose={() => setShowTypeModal(false)}
        onCreate={doCreate}
        conductores={conductores}
        unidades={unidades}
        isCreating={isCreating}
      />
    </div>
  )
}
