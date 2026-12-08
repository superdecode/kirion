import { useEffect, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { queuedRecepcionBoxCounts } from '../utils/queuedRecepcion'

/** Boxes of one order still waiting in the offline queue (0 when none). */
export function useQueuedBoxes(orderId) {
  return useOfflineStore((s) => queuedRecepcionBoxCounts(s.moduleQueue)[String(orderId)] || 0)
}

/**
 * Refetch the order lists and details once queued scans reach the server, instead of
 * waiting out their staleTime with counts that just lost the queued boxes.
 * Mount once per screen that shows order counts.
 */
export function useRefreshWhenQueueDrains() {
  const qc = useQueryClient()
  const total = useOfflineStore((s) => s.moduleQueue.filter((i) => i.type === 'recepcion_scan').length)
  const previous = useRef(total)
  useEffect(() => {
    if (total < previous.current) {
      qc.invalidateQueries({ queryKey: ['recepcion-orders'] })
      qc.invalidateQueries({ queryKey: ['recepcion-orders-active'] })
      qc.invalidateQueries({ queryKey: ['recepcion-order'] })
    }
    previous.current = total
  }, [total, qc])
}

/** Queued boxes per order id, for list screens that render many orders at once. */
export function useQueuedBoxCounts() {
  const moduleQueue = useOfflineStore((s) => s.moduleQueue)
  return useMemo(() => queuedRecepcionBoxCounts(moduleQueue), [moduleQueue])
}
