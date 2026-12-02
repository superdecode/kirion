import { useMemo } from 'react'
import { useAuthStore } from '../stores/authStore'
import { useOfflineStore } from '../stores/offlineStore'
import { useSurtidoStore } from '../../modules/Surtido/stores/surtidoStore'
import { useInventarioStore } from '../../modules/Inventario/stores/inventarioStore'
import { normalizeOwner } from '../offline/currentOwner'
import { listForeignItems } from '../services/pendingItems'
import { useDeadLetters } from './useDeadLetters'

/**
 * Everything the pending-items screen shows: dead letters (rejected for good) and
 * items captured by another user, which this user never replays.
 */
export function usePendingItems() {
  const dead = useDeadLetters()
  const user = useAuthStore((s) => s.user)
  const queue = useOfflineStore((s) => s.queue)
  const moduleQueue = useOfflineStore((s) => s.moduleQueue)
  const surtido = useSurtidoStore((s) => s.pendingSync)
  const inventario = useInventarioStore((s) => s.pendingSync)
  const foreign = useMemo(
    () => listForeignItems({ queue, moduleQueue, surtido, inventario }, normalizeOwner(user)),
    [queue, moduleQueue, surtido, inventario, user],
  )
  return { ...dead, foreign, total: dead.count + foreign.length }
}

/** Removes one foreign item from the store it lives in. Called only after the user confirmed. */
export function discardForeignItem({ source, ref }) {
  if (source === 'queue') useOfflineStore.getState().dequeue(ref)
  else if (source === 'moduleQueue') useOfflineStore.getState().dequeueModule(ref)
  else if (source === 'surtido') useSurtidoStore.setState((s) => ({ pendingSync: s.pendingSync.filter((i) => i.key !== ref) }))
  else if (source === 'inventario') useInventarioStore.setState((s) => ({ pendingSync: s.pendingSync.filter((i) => i.key !== ref) }))
}
