import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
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

  useEffect(() => {
    if (!query.data?.data) return
    const list = query.data.data?.records ?? query.data.data ?? []
    setSnapshot(buildBoxStockMap(list))
  }, [query.data, setSnapshot])

  return query
}
