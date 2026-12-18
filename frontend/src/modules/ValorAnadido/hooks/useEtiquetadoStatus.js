import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getEtiquetadoStatus } from '../services/valorAnadidoService'

const CHUNK = 100

/**
 * Estado de etiquetado registrado en Valor Anadido para varias ordenes (una sola fuente de
 * verdad para Despacho y Rastreo). Falla en silencio: Despacho no debe depender de esta consulta.
 */
export function useEtiquetadoStatus(obcs, enabled = true) {
  const key = useMemo(() => [...new Set((obcs ?? []).filter(Boolean))].sort().join(','), [obcs])
  const { data } = useQuery({
    queryKey: ['va-status', key],
    enabled: enabled && key !== '',
    staleTime: 20 * 1000,
    retry: 0,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const all = key.split(',')
      const rows = []
      for (let i = 0; i < all.length; i += CHUNK) {
        const res = await getEtiquetadoStatus(all.slice(i, i + CHUNK))
        rows.push(...(res.data ?? []))
      }
      return rows
    },
  })
  return useMemo(() => Object.fromEntries((data ?? []).map((r) => [r.outbound_order_no, r])), [data])
}
