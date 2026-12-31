import { useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuthStore } from '../../../core/stores/authStore'
import {
  getOutboundList, getOrderTracking, getRecords,
} from '../../Surtido/services/surtidoService'
import { getCacheStatus, subscribeSheetCache } from '../../WmsHub/services/googleSheetsService'
import { trackingDaysFor } from '../../Surtido/utils/trackingWindow'
import { getOverview, getOperators, getTeams } from '../services/valorAnadidoService'
import { buildRows, buildOrderIndex } from '../utils/etiquetado'

const BY_OBC = (list, key = 'outbound_order_no') =>
  list.reduce((map, item) => { map[item[key]] = item; return map }, {})

/**
 * Misma fuente que Surtido y Despacho: la hoja de salidas (['wms-outbound']) y el seguimiento
 * de Surtido (['wms-order-tracking']). Solo se agrega el registro de Valor Anadido.
 */
export function useValorAnadidoData({ dateFrom }) {
  const qc = useQueryClient()
  const backendOnline = useAuthStore((s) => s.backendOnline)
  const days = trackingDaysFor(dateFrom)

  const sheet = useQuery({
    queryKey: ['wms-outbound'], queryFn: getOutboundList, staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false, retry: 0, enabled: backendOnline,
  })
  const tracking = useQuery({
    queryKey: ['wms-order-tracking'], queryFn: () => getOrderTracking({ days }), staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false, retry: 0, enabled: backendOnline,
  })
  const overview = useQuery({
    queryKey: ['va-overview', days], queryFn: () => getOverview(days), staleTime: 15 * 1000,
    refetchOnWindowFocus: true, retry: 0, enabled: backendOnline,
  })
  const operators = useQuery({
    queryKey: ['va-operators'], queryFn: getOperators, staleTime: 60 * 1000,
    refetchOnWindowFocus: false, retry: 0, enabled: backendOnline,
  })
  const teams = useQuery({
    queryKey: ['va-teams'], queryFn: () => getTeams(), staleTime: 60 * 1000,
    refetchOnWindowFocus: false, retry: 0, enabled: backendOnline,
  })

  // La primera carga trae solo un tramo de la hoja: al llegar la lista completa se vuelve a leer.
  const isPartial = sheet.data?.data?.partial ?? false
  useEffect(() => {
    if (!isPartial) return undefined
    const reloadWhenFull = (type, status) => {
      if (type === 'outbound' && status.rows > 0 && !status.partial) qc.invalidateQueries({ queryKey: ['wms-outbound'] })
    }
    reloadWhenFull('outbound', getCacheStatus('outbound'))
    return subscribeSheetCache(reloadWhenFull)
  }, [isPartial, qc])

  const records = getRecords(sheet.data)
  const trackingList = getRecords(tracking.data)
  const vaList = overview.data?.data?.orders ?? []
  const dispatchList = overview.data?.data?.dispatch ?? []

  const rows = useMemo(() => buildRows(records, {
    trackingMap: BY_OBC(trackingList),
    vaMap: BY_OBC(vaList),
    dispatchMap: Object.fromEntries(dispatchList.map((d) => [d.outbound_order_no, d.dispatch_estado])),
  }), [records, trackingList, vaList, dispatchList])

  const index = useMemo(() => buildOrderIndex(records), [records])
  const vaMap = useMemo(() => BY_OBC(vaList), [vaList])

  return {
    rows, index, vaMap, records, isPartial,
    updatedAt: sheet.dataUpdatedAt || null,
    refreshing: sheet.isFetching || overview.isFetching,
    operators: operators.data?.data ?? [],
    teams: teams.data?.data ?? [],
    isLoading: sheet.isLoading || overview.isLoading,
    isError: sheet.isError || overview.isError,
    error: sheet.error || overview.error,
    refetchAll: () => Promise.all([sheet.refetch(), tracking.refetch(), overview.refetch(), teams.refetch()]),
    backendOnline,
  }
}
