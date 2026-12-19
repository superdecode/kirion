import { useState, useMemo, useRef, useCallback, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, PackageX, AlertTriangle, ChevronDown } from 'lucide-react'
import ScanInputBar from '../../Shared/Wms/ScanInputBar'
import { playSound, initAudio } from '../../Shared/Wms/playSound'
import LoadingSpinner from '../../../core/components/common/LoadingSpinner'
import { useToastStore } from '../../../core/stores/toastStore'
import { useAuthStore } from '../../../core/stores/authStore'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { normalizeScanCode } from '../../Shared/Wms/normalizeCode'
import { refreshSheet, reloadOutboundSheet } from '../../WmsHub/services/googleSheetsService'
import {
  getOutboundBatchByDate, commitPickBatch, verifyPickBatch, getOrdersValidationState, reportPickRejection,
} from '../services/surtidoService'
import { buildLotePool } from '../utils/lotePool'
import { useLoteDraft } from '../hooks/useLoteDraft'
import { mergeSnapshots, queuedLoteSnapshots } from '../utils/queuedLote'
import LoteResumenCards from './LoteResumenCards'
import LoteUbicacionGate from './LoteUbicacionGate'
import LoteTarimaPanel from './LoteTarimaPanel'
import LoteResultBar from './LoteResultBar'
import LoteRechazosPanel from './LoteRechazosPanel'
import LotePoolSidebar from './LotePoolSidebar'
import LoteForzarFechaModal from './LoteForzarFechaModal'
import LoteConfirmarModal from './LoteConfirmarModal'
import LoteDepuradoraModal from './LoteDepuradoraModal'
import { excludeOrdersFromPayload } from '../utils/loteDraft'

const RESULT_BAR_MS = 10_000

// Razones que sí se registran para trazabilidad — un duplicado sigue siendo
// una caja real de la orden, así que también cuenta como algo a revisar.
const REJECTION_REASONS = new Set(['not_found', 'ambiguous', 'already_validated', 'duplicate'])

export default function ValidarPorLote({ tabId, fecha, isActive, onSessionChange, onCloseTab }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const user = useAuthStore(s => s.user)
  const hasPermission = useAuthStore(s => s.hasPermission)
  const isOffline = useOfflineStore(s => s.status === 'offline')

  const scanRef = useRef(null)
  const [forzarModal, setForzarModal] = useState(null)
  const [confirmarModal, setConfirmarModal] = useState(null)
  // Depuradora: ordenes que el servidor ya tiene validadas y la decision (dejar / eliminar) de cada una.
  const [conflicts, setConflicts] = useState([])
  const [decisions, setDecisions] = useState({})
  const [notes, setNotes] = useState('')
  // En desktop el panel de órdenes vive "en flujo" y arranca visible; en
  // pantallas <lg pasa a ser un bottom sheet (ver LotePoolSidebar) que
  // taparía el escaneo si arrancara abierto, así que ahí arranca cerrado.
  const [sidebarVisible, setSidebarVisible] = useState(
    () => typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches
  )
  const [rechazosAbiertos, setRechazosAbiertos] = useState(false)
  const [ultimoResultado, setUltimoResultado] = useState(null)
  const resultTimerRef = useRef(null)

  const permission = hasPermission('surtido.validacion', 'eliminar') ? 'eliminar' : 'crear'
  const canCreate = hasPermission('surtido.validacion', 'crear')
  const operadorNombre = user?.nombre_completo || user?.email || ''

  // Un 503/red caída a mitad de carga no debe traducirse en "no hay órdenes
  // hoy": el operador seguiría escaneando contra un pool vacío y cada caja
  // real le saldría "no encontrada". Dos reintentos con backoff cubren un
  // hipo transitorio del backend; si de verdad está caído, isError lo dice.
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['surtido-lote-pool', fecha],
    queryFn: () => getOutboundBatchByDate(fecha),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 2,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 5000),
    // Default networkMode 'online' pauses the query (isLoading stays true forever)
    // while navigator.onLine is false, so getOutboundBatchByDate's own persisted-cache
    // fallback (loadSheet's readOutboundRowsCache) never runs — the lote tab is stuck
    // on "Cargando lote..." with no way out. Same fix already applied to every other
    // offline-critical query in Validacion.jsx (por-orden flow); this one was missed.
    networkMode: 'always',
  })

  const pool = useMemo(
    () => buildLotePool(data?.data?.orders ?? [], fecha),
    [data, fecha]
  )

  // Estado real de cada orden del pool: cuáles ya se validaron (por orden o
  // por lote). Sin esto el operador escanearía cajas que el commit rechazaría.
  const obcs = useMemo(() => pool.orders.map(o => o.outboundOrderNo), [pool])
  const { data: estadoData } = useQuery({
    queryKey: ['surtido-lote-estado', fecha, obcs.length],
    queryFn: () => getOrdersValidationState(obcs),
    enabled: obcs.length > 0,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
    // No offline fallback here (getOrdersValidationState always hits the network) — but
    // pausing under 'online' silently leaves validatedOrders empty with no error surfaced.
    // 'always' lets it fail fast and consistently with the other queries on this screen;
    // the operator still isn't blocked (an empty validatedOrders set just means nothing
    // looks locked yet, same as if this had never resolved).
    networkMode: 'always',
  })
  // Lotes confirmados offline que aún esperan en la cola: el borrador ya se limpió, así que
  // sin esto el panel los mostraba como intactos hasta que la cola se sincronizara.
  const moduleQueue = useOfflineStore((s) => s.moduleQueue)
  const queuedSnapshots = useMemo(() => queuedLoteSnapshots(moduleQueue), [moduleQueue])
  const queuedLoteCount = useMemo(() => moduleQueue.filter((i) => i.type === 'lote_commit').length, [moduleQueue])
  const validatedOrders = useMemo(() => {
    const locked = new Set((estadoData?.data ?? []).filter(o => o.locked).map(o => o.outbound_order_no))
    for (const [obc, snapshot] of queuedSnapshots) if (snapshot.locked) locked.add(obc)
    return locked
  }, [estadoData, queuedSnapshots])
  // Conteos reales (total_scanned/total_expected) de una orden que ya se
  // validó en otra sesión — el panel los usa en vez del progreso de este
  // borrador, que para esas órdenes siempre está vacío.
  const validationSnapshots = useMemo(
    () => mergeSnapshots(
      new Map((estadoData?.data ?? []).filter(o => o.locked).map(o => [o.outbound_order_no, o])),
      queuedSnapshots
    ),
    [estadoData, queuedSnapshots]
  )

  // Cuando un lote en cola llega al servidor, el estado real de las órdenes cambió:
  // se refresca en vez de esperar al staleTime.
  const prevQueuedLoteCount = useRef(queuedLoteCount)
  useEffect(() => {
    if (queuedLoteCount < prevQueuedLoteCount.current) {
      qc.invalidateQueries({ queryKey: ['surtido-lote-estado'] })
      qc.invalidateQueries({ queryKey: ['wms-order-tracking'] })
    }
    prevQueuedLoteCount.current = queuedLoteCount
  }, [queuedLoteCount, qc])

  const lote = useLoteDraft({
    tabId, dateKey: fecha, pool, operatorId: user?.id, permission, validatedOrders,
  })

  const ubicacionPorTarima = useMemo(
    () => new Map(lote.draft.tarimas.filter(tar => tar.ubicacionNota).map(tar => [tar.ref, tar.ubicacionNota])),
    [lote.draft.tarimas]
  )

  const ordenesConEscaneos = useMemo(
    () => new Set(lote.draft.scans.filter(s => s.result === 'ok' && s.orderNo).map(s => s.orderNo)).size,
    [lote.draft.scans]
  )
  const summaryExtendido = { ...lote.summary, ordenesConEscaneos }

  useEffect(() => {
    if (!isActive) return
    const handler = () => initAudio()
    window.addEventListener('pointerdown', handler, { once: true })
    return () => window.removeEventListener('pointerdown', handler)
  }, [isActive])

  useEffect(() => () => { if (resultTimerRef.current) clearTimeout(resultTimerRef.current) }, [])

  const focusScan = useCallback(() => {
    requestAnimationFrame(() => scanRef.current?.focus())
  }, [])

  const mostrarResultado = useCallback((outcome) => {
    setUltimoResultado({ ...outcome, id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}` })
    if (resultTimerRef.current) clearTimeout(resultTimerRef.current)
    resultTimerRef.current = setTimeout(() => setUltimoResultado(null), RESULT_BAR_MS)
  }, [])

  // Un rechazo se manda al servidor apenas ocurre — no espera a que el lote se
  // confirme, así que sobrevive aunque el operador cancele todo el borrador.
  const registrarRechazo = useCallback((outcome, tarimaRef) => {
    if (!REJECTION_REASONS.has(outcome.result)) return
    reportPickRejection({
      fecha_lote: fecha,
      scanned_code: outcome.code,
      normalized_code: normalizeScanCode(outcome.code) || outcome.code,
      reason: outcome.result,
      related_order_no: outcome.orderNo || null,
      tarima_ref: tarimaRef,
    })
  }, [fecha])

  const aplicarOutcome = useCallback((outcome) => {
    if (outcome.result === 'ok') {
      playSound('success')
    } else if (outcome.result === 'duplicate') {
      playSound('duplicate')
    } else {
      playSound('error')
    }
    mostrarResultado(outcome)
    registrarRechazo(outcome, lote.draft.activeTarimaRef)
    focusScan()
  }, [focusScan, mostrarResultado, registrarRechazo, lote.draft.activeTarimaRef])

  const handleScan = useCallback((rawCode) => {
    if (!canCreate) return
    const outcome = lote.scan(rawCode)
    if (outcome.result === 'needs_force') {
      playSound('suspicious')
      setForzarModal({ ...outcome, rawCode })
      return
    }
    aplicarOutcome(outcome)
  }, [canCreate, lote, aplicarOutcome])

  function confirmarForzado() {
    const pendiente = forzarModal
    setForzarModal(null)
    if (!pendiente) return
    aplicarOutcome(lote.forceScan(pendiente.rawCode))
  }

  function handleSetUbicacion(ubicacion) {
    const error = lote.setUbicacion(ubicacion)
    if (!error) {
      playSound('complete')
      focusScan()
      return null
    }
    playSound('error')
    return error.summary || t('surtido.lote.tarima.ubicacionInvalida')
  }

  function handleNextTarima() {
    const error = lote.nextTarima()
    if (error === 'sin_escaneos') {
      toast.warning(t('surtido.lote.tarima.sinEscaneos'))
    }
  }

  // Encola el commit en la cola offline genérica (misma que usan
  // recepcion/despacho/inventario): sobrevive a un refresh o apagón porque
  // vive en localStorage, y se reenvía sola en cuanto ConnectionBanner
  // detecta que volvió la red. Solo entonces se limpia el borrador local —
  // el payload ya quedó respaldado en la cola, así que no se pierde nada.
  function encolarCommit() {
    useOfflineStore.getState().enqueueModule({ type: 'lote_commit', payload: lote.commitPayload(notes) })
    toast.success(t('surtido.lote.confirmar.encolado'))
    setConfirmarModal(null)
    setNotes('')
    lote.cancelDraft()
  }

  function abrirDepuradora(orders) {
    const lista = orders.map(o => ({ ...o, draftBoxes: lote.boxCounts.get(o.outbound_order_no) || 0 }))
    setConflicts(lista)
    setDecisions(Object.fromEntries(lista.map(o => [o.outbound_order_no, 'dejar'])))
    setConfirmarModal(null)
  }

  // Con conexion, al abrir la confirmacion se revisa el lote contra el servidor (sin guardar nada): si hay
  // ordenes ya validadas se abre la depuradora de una vez, en vez de descubrirlo con un error al confirmar.
  const [verify, setVerify] = useState({ status: 'idle' })
  useEffect(() => {
    if (confirmarModal !== 'confirmar') { setVerify({ status: 'idle' }); return undefined }
    if (isOffline) { setVerify({ status: 'offline' }); return undefined }
    let cancelled = false
    setVerify({ status: 'loading' })
    verifyPickBatch(lote.commitPayload(notes))
      .then((res) => {
        if (cancelled) return
        const data = res?.data ?? {}
        if ((data.conflictos ?? []).length > 0) {
          abrirDepuradora(data.conflictos)
          setVerify({ status: 'idle' })
          return
        }
        setVerify({ status: 'ok', porGuardar: (data.por_guardar ?? []).length, yaGuardadas: (data.ya_guardadas ?? []).length })
      })
      .catch(() => { if (!cancelled) setVerify({ status: 'error' }) })
    return () => { cancelled = true }
    // Solo al abrir la confirmacion: las notas y el borrador no deben relanzar la verificacion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmarModal, isOffline])

  // Tras depurar: se queda en el borrador solo lo que el operador decidio "dejar"; si no queda nada, se limpia.
  function cerrarDepuradora() {
    const dejar = conflicts.map(o => o.outbound_order_no).filter(obc => decisions[obc] === 'dejar')
    if (dejar.length > 0) lote.keepOrders(dejar)
    else lote.cancelDraft()
    setConflicts([])
    setDecisions({})
  }

  const conflictObcs = conflicts.map(o => o.outbound_order_no)
  const porGuardar = conflicts.length === 0 ? [] : lote.commitPayload(notes).orders
    .filter(o => !conflictObcs.includes(o.outbound_order_no))
    .map(o => ({ obc: o.outbound_order_no, boxes: o.events.filter(e => e.scan_result === 'ok').length }))

  function aplicarDepuradora() {
    if (porGuardar.length === 0) { cerrarDepuradora(); return }
    doCommit(conflictObcs)
  }

  const { mutate: doCommit, isPending: isCommitting } = useMutation({
    mutationFn: (exclude = []) => commitPickBatch(excludeOrdersFromPayload(lote.commitPayload(notes), exclude)),
    onSuccess: (res, excluded = []) => {
      const loteNumero = res?.data?.batch?.lote_numero || ''
      // Reintento de un commit que el servidor ya habia aplicado: el lote ya existe, no se duplica.
      const yaSincronizadas = res?.data?.already_synced ?? []
      if (res?.data?.replay) {
        toast.success(t('surtido.lote.confirmar.yaGuardado').replace('{lote}', loteNumero))
      } else {
        toast.success(t('surtido.lote.confirmar.exito').replace('{lote}', loteNumero))
        if (yaSincronizadas.length > 0) toast.info(t('surtido.lote.confirmar.yaSincronizadas').replace('{n}', yaSincronizadas.length))
      }
      setConfirmarModal(null)
      setNotes('')
      if (excluded.length > 0) cerrarDepuradora()
      else lote.cancelDraft()
      qc.invalidateQueries({ queryKey: ['surtido-lote-estado'] })
      qc.invalidateQueries({ queryKey: ['surtido-scan-sessions'] })
      qc.invalidateQueries({ queryKey: ['wms-order-tracking'] })
    },
    // El borrador NO se borra en un error del servidor (ej. ya validado por
    // otro operador): el operador tiene que revisar y decidir. Pero si la
    // petición nunca llegó al servidor (red caída a media confirmación,
    // err.response viene vacío), no tiene sentido bloquear al operador — se
    // encola para reenvío automático, igual que si hubiera confirmado offline.
    onError: (err) => {
      if (!err?.response) {
        encolarCommit()
        return
      }
      const data = err.response.data
      if (data?.code === 'ORDERS_ALREADY_VALIDATED') {
        // En vez de un error: se abre la depuradora para guardar las que faltan y decidir sobre las que ya estan.
        abrirDepuradora(data.details?.orders ?? [])
        // El estado del pool quedó viejo: se refresca para bloquear esas cajas.
        qc.invalidateQueries({ queryKey: ['surtido-lote-estado'] })
        return
      }
      toast.error(data?.error || t('surtido.lote.confirmar.error'))
    },
  })

  // Sin red no se bloquea al operador: puede confirmar igual y el lote se
  // encola para enviarse solo en cuanto vuelva la conexión (ver encolarCommit).
  function abrirConfirmacion() {
    setConfirmarModal('confirmar')
  }

  async function handleRefreshSheet() {
    await refreshSheet('outbound')
    refetch()
  }

  const [isReloading, setIsReloading] = useState(false)

  async function handleManualRefresh() {
    setIsReloading(true)
    try {
      await reloadOutboundSheet()
      await refetch()
      await qc.invalidateQueries({ queryKey: ['surtido-lote-estado'] })
      toast.success(t('surtido.lote.refrescar.exito'))
    } catch {
      toast.error(t('surtido.lote.refrescar.error'))
    } finally {
      setIsReloading(false)
      focusScan()
    }
  }

  // Los botones de operación (cancelar/confirmar/panel) viven en la cabecera
  // compartida de la página — no en una barra propia de este componente. Mismo
  // mecanismo que ya usa TabSession para el modo por orden (onSessionChange).
  useEffect(() => {
    if (!onSessionChange) return
    if (!isActive || pool.orders.length === 0) { onSessionChange(null); return }
    onSessionChange({
      kind: 'por_lote',
      fecha,
      isOffline,
      // Disponible siempre que haya una sesión de lote abierta — igual que el
      // botón Cancelar del modo por orden, que no depende de haber escaneado
      // nada: sirve para abandonar la operación completa en cualquier momento.
      canCancel: canCreate,
      onCancel: () => setConfirmarModal('cancelar'),
      // Offline ya no bloquea: abrirConfirmacion encola el envío para cuando
      // vuelva la red (ver encolarCommit).
      canConfirm: canCreate && lote.summary.cajasValidadas > 0,
      onConfirm: abrirConfirmacion,
      onRefresh: handleManualRefresh,
      isRefreshing: isReloading,
      panelCount: pool.orders.length,
      panelVisible: sidebarVisible,
      onTogglePanel: () => setSidebarVisible(v => !v),
    })
  }, [
    onSessionChange, isActive, pool.orders.length, fecha, isOffline,
    lote.summary.cajasValidadas, canCreate, sidebarVisible, isReloading,
  ]) // eslint-disable-line react-hooks/exhaustive-deps

  if (isLoading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3">
        <LoadingSpinner />
        <p className="text-xs text-warm-500">{t('surtido.lote.cargando')}</p>
      </div>
    )
  }

  if (isError) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
        <div className="w-16 h-16 rounded-2xl bg-danger-50 flex items-center justify-center mb-4">
          <AlertTriangle className="w-8 h-8 text-danger-400" />
        </div>
        <h2 className="text-base font-bold text-warm-800 mb-1">{t('surtido.lote.error.title')}</h2>
        <p className="text-xs text-warm-500 max-w-sm leading-relaxed mb-4">{t('surtido.lote.error.desc')}</p>
        <button
          onClick={() => refetch()}
          disabled={isFetching}
          className="btn-secondary inline-flex items-center gap-2 text-sm disabled:opacity-40"
        >
          <RefreshCw size={14} className={isFetching ? 'animate-spin' : ''} />
          {t('surtido.lote.vacio.refrescar')}
        </button>
      </div>
    )
  }

  // Orders whose raw WMS date breaks the fixed DD/MM/AAAA rule never resolve to a
  // dateKey — they silently fall out of this date's pool instead of landing in the
  // wrong one. Scanning against an incomplete pool would reject real boxes as
  // "no encontrada", so this blocks the whole lote until the source data is fixed.
  if (pool.dateErrors.length > 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
        <div className="w-16 h-16 rounded-2xl bg-danger-50 flex items-center justify-center mb-4">
          <AlertTriangle className="w-8 h-8 text-danger-500" />
        </div>
        <h2 className="text-base font-bold text-warm-800 mb-1">{t('surtido.lote.fechaError.title')}</h2>
        <p className="text-xs text-warm-500 max-w-sm leading-relaxed mb-3">
          {t('surtido.lote.fechaError.desc').replace('{n}', String(pool.dateErrors.length))}
        </p>
        <ul className="text-[11px] text-danger-700 font-mono space-y-1 mb-4 max-h-40 overflow-y-auto text-left">
          {pool.dateErrors.map((e, i) => (
            <li key={i}>{e.outboundOrderNo}: {e.error}</li>
          ))}
        </ul>
        <button
          onClick={handleRefreshSheet}
          disabled={isFetching}
          className="btn-secondary inline-flex items-center gap-2 text-sm disabled:opacity-40"
        >
          <RefreshCw size={14} className={isFetching ? 'animate-spin' : ''} />
          {t('surtido.lote.vacio.refrescar')}
        </button>
      </div>
    )
  }

  if (pool.orders.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
        <div className="w-16 h-16 rounded-2xl bg-warm-100 flex items-center justify-center mb-4">
          <PackageX className="w-8 h-8 text-warm-400" />
        </div>
        <h2 className="text-base font-bold text-warm-800 mb-1">{t('surtido.lote.vacio.title')}</h2>
        <p className="text-xs text-warm-500 max-w-sm leading-relaxed mb-4">{t('surtido.lote.vacio.desc')}</p>
        <button
          onClick={handleRefreshSheet}
          disabled={isFetching}
          className="btn-secondary inline-flex items-center gap-2 text-sm disabled:opacity-40"
        >
          <RefreshCw size={14} className={isFetching ? 'animate-spin' : ''} />
          {t('surtido.lote.vacio.refrescar')}
        </button>
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 min-w-0">
        <div className="flex-1 flex flex-col min-h-0 min-w-0 overflow-y-auto px-3 py-3 sm:px-4 sm:py-4 space-y-3">
          {/* Fecha del lote — la pestaña ya lleva el mismo dato; esto solo lo
              confirma sin repetir la cabecera de la página. */}
          <p className="text-[11px] font-semibold text-warm-500">
            {t('surtido.lote.borrador')} · <span className="font-mono text-warm-600">{fecha}</span>
          </p>

          <LoteResumenCards summary={lote.summary} />

          {!lote.activeTarimaHasUbicacion ? (
            <LoteUbicacionGate
              tarimaRef={lote.draft.activeTarimaRef}
              onConfirm={handleSetUbicacion}
              isActive={isActive}
            />
          ) : (
            <>
              <ScanInputBar
                inputRef={scanRef}
                onSubmit={handleScan}
                placeholder={t('surtido.lote.scan.placeholder')}
                buttonLabel={t('surtido.lote.scan.boton')}
                disabled={!canCreate}
              />
              <LoteResultBar
                result={ultimoResultado}
                canUndo={Boolean(ultimoResultado) && lote.canRemoveScanById(ultimoResultado.scanId)}
                onUndo={() => { lote.removeScanById(ultimoResultado.scanId); setUltimoResultado(null); focusScan() }}
              />
            </>
          )}

          <LoteTarimaPanel
            draft={lote.draft}
            onNextTarima={handleNextTarima}
            onRemoveTarima={lote.removeTarimaByRef}
            canRemoveTarima={lote.canRemoveTarimaByRef}
          />

          <div className="card overflow-hidden">
            <button
              onClick={() => setRechazosAbiertos(v => !v)}
              className="w-full px-4 py-2.5 flex items-center gap-2 hover:bg-warm-50 transition-colors"
            >
              <AlertTriangle size={13} className="text-danger-500 shrink-0" />
              <span className="text-xs font-semibold text-warm-600">{t('surtido.lote.tabs.rechazos')}</span>
              {lote.rejected.length > 0 && (
                <span className="badge text-[10px] font-bold bg-danger-100 text-danger-700">{lote.rejected.length}</span>
              )}
              <ChevronDown size={13} className={`ml-auto text-warm-400 transition-transform ${rechazosAbiertos ? 'rotate-180' : ''}`} />
            </button>
            {rechazosAbiertos && (
              <div className="border-t border-warm-100">
                <LoteRechazosPanel rejected={lote.rejected} />
              </div>
            )}
          </div>
        </div>

        <LotePoolSidebar
          pool={pool}
          progress={lote.progress}
          visible={sidebarVisible}
          onToggle={() => setSidebarVisible(v => !v)}
          operadorNombre={operadorNombre}
          ubicacionPorTarima={ubicacionPorTarima}
          validatedOrders={validatedOrders}
          validationSnapshots={validationSnapshots}
          canRemoveScanById={lote.canRemoveScanById}
          onRemoveScan={lote.removeScanById}
        />
      </div>

      <LoteForzarFechaModal
        isOpen={Boolean(forzarModal)}
        outcome={forzarModal}
        onConfirm={confirmarForzado}
        onCancel={() => { setForzarModal(null); focusScan() }}
      />

      <LoteConfirmarModal
        isOpen={Boolean(confirmarModal)}
        mode={confirmarModal ?? 'confirmar'}
        summary={summaryExtendido}
        notes={notes}
        onNotesChange={setNotes}
        verify={verify}
        isPending={isCommitting}
        onClose={() => setConfirmarModal(null)}
        onConfirm={() => {
          if (confirmarModal === 'cancelar') {
            setNotes('')
            setConfirmarModal(null)
            // Cancelar borra el borrador y cierra la pestaña — no deja una
            // sesión "vacía" abierta que el operador tendría que cerrar
            // aparte, y evita que los botones de la cabecera queden
            // huérfanos apuntando a un lote que ya no existe.
            if (onCloseTab) onCloseTab()
            else lote.cancelDraft()
            return
          }
          if (isOffline) {
            encolarCommit()
            return
          }
          doCommit()
        }}
      />

      <LoteDepuradoraModal
        isOpen={conflicts.length > 0}
        toSave={porGuardar}
        conflicts={conflicts}
        decisions={decisions}
        onDecision={(obc, choice) => setDecisions(prev => ({ ...prev, [obc]: choice }))}
        onSetAll={(choice) => setDecisions(Object.fromEntries(conflictObcs.map(obc => [obc, choice])))}
        onApply={aplicarDepuradora}
        onClose={() => { setConflicts([]); setDecisions({}) }}
        isPending={isCommitting}
      />
    </div>
  )
}
