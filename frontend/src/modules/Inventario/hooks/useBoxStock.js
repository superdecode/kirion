import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { useInventarioStore } from '../stores/inventarioStore'
import { getBoxStock } from '../services/inventarioService'
import { buildBoxStockMap } from '../utils/boxStockMap'

export function useBoxStock() {
  const setSnapshot = useInventarioStore(s => s.setInventorySnapshot)

  const query = useQuery({
    queryKey: ['wms-box-stock'],
    // Called without arguments: react-query's context must not reach the options.
    queryFn: () => getBoxStock(),
    networkMode: 'always',
    staleTime: 5 * 60 * 1000,
  })

  // The first load can fail in the moment the connection drops, before the app knows it is
  // offline (the saved stock is only served once it does). Retry when that flips.
  const isOffline = useOfflineStore((s) => s.status === 'offline')
  const { data, refetch } = query
  useEffect(() => {
    if (isOffline && !data) refetch()
  }, [isOffline, data, refetch])

  useEffect(() => {
    if (!query.data?.data) return
    const list = query.data.data?.records ?? query.data.data ?? []
    setSnapshot(buildBoxStockMap(list))
  }, [query.data, setSnapshot])

  return query
}
