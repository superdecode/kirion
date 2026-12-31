import { useEffect, useMemo, useState, useCallback } from 'react'
import { UserCheck, Users } from 'lucide-react'
import Header from '../../../core/components/layout/Header'
import LoadingSpinner from '../../../core/components/common/LoadingSpinner'
import Modal from '../../../core/components/common/Modal'
import DataSyncStatus from '../../../core/components/common/DataSyncStatus'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { useAuthStore } from '../../../core/stores/authStore'
import { getToday, subtractDays, addDays } from '../../../core/utils/dateFormat'
import { useValorAnadidoData } from '../hooks/useValorAnadidoData'
import { visibleRows, emptyFilters } from '../utils/filters'
import { workloadByOperator } from '../utils/etiquetado'
import { buildExportRows, exportHeaders } from '../utils/exportRows'
import { exportOrders } from '../services/valorAnadidoService'
import { trackingDaysFor } from '../../Surtido/utils/trackingWindow'
import AssignPanel from '../components/AssignPanel'
import SelectedAssignModal from '../components/SelectedAssignModal'
import BulkStatusModal from '../components/BulkStatusModal'
import CompleteMode from '../components/CompleteMode'
import OrdersTable from '../components/OrdersTable'
import OrdersFilters from '../components/OrdersFilters'
import OrderTabs from '../components/OrderTabs'
import OrderDetailModal from '../components/OrderDetailModal'
import ReopenModal from '../components/ReopenModal'
import MembersModal from '../components/MembersModal'
import OperatorsView from '../components/OperatorsView'
import { apiErrorText } from '../utils/apiError'

const defaultWindow = () => { const to = addDays(getToday(), 7); return { dateFrom: subtractDays(to, 30), dateTo: to } }

export default function Ordenes() {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const { hasPermission, user } = useAuthStore()
  const can = {
    assign: hasPermission('valor_anadido.asignar', 'crear'),
    reassign: hasPermission('valor_anadido.asignar', 'actualizar'),
    complete: hasPermission('valor_anadido.completar', 'crear'),
    resolve: hasPermission('valor_anadido.completar', 'actualizar'),
    reopen: hasPermission('valor_anadido.reabrir', 'actualizar'),
    export: hasPermission('valor_anadido.exportar', 'exportar'),
    teamsCreate: hasPermission('valor_anadido.equipos', 'crear'),
    teamsEdit: hasPermission('valor_anadido.equipos', 'actualizar'),
    operatorsCreate: hasPermission('valor_anadido.equipos', 'crear'),
    operatorsUpdate: hasPermission('valor_anadido.equipos', 'actualizar'),
    operatorsDelete: hasPermission('valor_anadido.equipos', 'eliminar'),
  }

  // Los filtros sobreviven a cambiar de pantalla y volver.
  const storeKey = `kirion_va_filters_v1_${user?.id || 'guest'}`
  const [filters, setFilters] = useState(() => {
    try { return { ...emptyFilters, ...defaultWindow(), ...JSON.parse(sessionStorage.getItem(storeKey) || '{}') } } catch { return { ...emptyFilters, ...defaultWindow() } }
  })
  useEffect(() => { try { sessionStorage.setItem(storeKey, JSON.stringify(filters)) } catch { /* sin almacenamiento */ } }, [filters, storeKey])
  const patch = useCallback((p) => { setFilters((f) => ({ ...f, ...p })); setPage(1); setSelected(new Set()) }, [])

  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [selected, setSelected] = useState(() => new Set())
  const [completeMode, setCompleteMode] = useState(false)
  const [detailObc, setDetailObc] = useState(null)
  const [reopenObc, setReopenObc] = useState(null)
  const [membersRow, setMembersRow] = useState(null)
  const [operatorsOpen, setOperatorsOpen] = useState(false)
  const [assignOpen, setAssignOpen] = useState(false)
  const [bulk, setBulk] = useState(null) // 'assign' | 'status' sobre lo seleccionado

  const data = useValorAnadidoData({ dateFrom: filters.dateFrom })
  const { counts, rows: filtered } = useMemo(() => visibleRows(data.rows, filters), [data.rows, filters])
  const pageRows = useMemo(() => filtered.slice((page - 1) * pageSize, page * pageSize), [filtered, page, pageSize])
  const workload = useMemo(() => workloadByOperator(data.rows), [data.rows])

  const toggle = useCallback((obc) => setSelected((s) => { const n = new Set(s); if (n.has(obc)) n.delete(obc); else n.add(obc); return n }), [])
  const toggleAll = useCallback((rows, allChecked) => setSelected((s) => { const n = new Set(s); rows.forEach((r) => (allChecked ? n.delete(r.obc) : n.add(r.obc))); return n }), [])

  const doExport = async (onlySelected = false) => {
    try {
      const server = await exportOrders(trackingDaysFor(filters.dateFrom))
      const XLSX = await import('xlsx')
      const sheet = XLSX.utils.aoa_to_sheet([exportHeaders(t), ...buildExportRows(onlySelected ? filtered.filter((r) => selected.has(r.obc)) : filtered, server.data, t)])
      const book = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(book, sheet, t('va.title'))
      XLSX.writeFile(book, `valor-anadido-${getToday()}.xlsx`)
    } catch (err) {
      toast.error(err?.response?.status === 403 ? t('va.noPermission') : t('toast.error'))
    }
  }

  const selectedRows = data.rows.filter((r) => selected.has(r.obc))
  const openAssign = () => (selected.size > 0 ? setBulk('assign') : setAssignOpen(true))
  const bulkDone = () => { setBulk(null); setSelected(new Set()) }

  const title = t('va.title')
  const actions = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <div className="hidden sm:block">
        <DataSyncStatus records={data.records.length} updatedAt={data.updatedAt} onRefresh={data.refetchAll} refreshing={data.refreshing} />
      </div>
      <button type="button" className="btn-ghost inline-flex items-center gap-1.5 text-xs" onClick={() => setOperatorsOpen(true)}><Users size={14} /> {t('va.operators.manage')}</button>
    </div>
  )

  if (data.isLoading) return <><Header title={title} subtitle={t('va.subtitle')} /><div className="p-8"><LoadingSpinner /></div></>

  return (
    <div className="flex h-full flex-col">
      <Header title={title} subtitle={t('va.subtitle')} actions={actions} />
      <OrdersFilters filters={filters} onPatch={patch} operators={data.operators} can={can}
        partial={data.isPartial} total={filtered.length} onExport={() => doExport()}
        onClear={() => patch({ ...emptyFilters, ...defaultWindow(), tab: filters.tab })}
        completeMode={completeMode} onToggleComplete={() => setCompleteMode((v) => !v)}
        onAssign={openAssign} selectedCount={selected.size} />
      <OrderTabs selected={filters.tab} counts={counts} onChange={(tab) => patch({ tab, dateBy: '' })} />

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {data.isError && <p role="alert" className="rounded-xl bg-danger-50 px-3 py-2 text-xs font-semibold text-danger-700">{t('va.loadError')} {data.error?.response?.data?.error ? apiErrorText(data.error, t) : data.error?.message}</p>}
        {!data.backendOnline && <p className="rounded-xl bg-warning-100 px-3 py-2 text-xs font-semibold text-warning-800">{t('va.offline')}</p>}
        {completeMode && can.complete && (
          <CompleteMode operators={data.operators} teams={data.teams} index={data.index} vaMap={data.vaMap}
            canAssign={can.assign} online={data.backendOnline} onExit={() => setCompleteMode(false)} />
        )}
        <OrdersTable rows={pageRows} total={filtered.length} page={page} pageSize={pageSize} onPageChange={setPage}
          onPageSizeChange={(n) => { setPageSize(n); setPage(1) }} selected={selected} onToggle={toggle} onToggleAll={toggleAll}
          onSelectFiltered={() => setSelected(new Set(filtered.map((r) => r.obc)))}
          onClearSelected={() => setSelected(new Set())} onAssign={openAssign} onStatus={() => setBulk('status')} onExportSelected={() => doExport(true)}
          can={can} onOpen={setDetailObc} />
      </div>

      <Modal isOpen={operatorsOpen} onClose={() => setOperatorsOpen(false)} title={t('va.operators.manage')} icon={Users} size="lg">
        {operatorsOpen && <OperatorsView operators={data.operators} teams={data.teams} can={can} />}
      </Modal>
      <Modal isOpen={assignOpen} onClose={() => setAssignOpen(false)} title={t('va.assign.title')} icon={UserCheck} size="lg">
        {assignOpen && (
          <AssignPanel operators={data.operators} teams={data.teams} index={data.index} vaMap={data.vaMap}
            workload={workload} canUnassign={can.reassign} />
        )}
      </Modal>
      {bulk === 'assign' && <SelectedAssignModal rows={selectedRows} operators={data.operators} teams={data.teams} onClose={() => setBulk(null)} onDone={bulkDone} />}
      {bulk === 'status' && <BulkStatusModal rows={selectedRows} can={can} onClose={() => setBulk(null)} onDone={bulkDone} />}
      <OrderDetailModal key={detailObc ?? 'none'} row={data.rows.find((r) => r.obc === detailObc) ?? null} can={can} onClose={() => setDetailObc(null)}
        onReopen={(obc) => { setDetailObc(null); setReopenObc(obc) }} onMembers={(row) => { setDetailObc(null); setMembersRow(row) }} />
      <ReopenModal obc={reopenObc} onClose={() => setReopenObc(null)} />
      <MembersModal row={membersRow} operators={data.operators} onClose={() => setMembersRow(null)} />
    </div>
  )
}
