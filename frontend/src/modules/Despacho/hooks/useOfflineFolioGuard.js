import { useMemo } from 'react'
import { useToastStore } from '../../../core/stores/toastStore'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { guardServerAction } from '../utils/offlineFolio'

/**
 * Returns the given actions wrapped so that, while `folioId` is a temp id of a
 * folio created offline, they show a "requires connection" toast instead of
 * calling the server. Wrapped functions stay stable while the inputs do.
 * @template {Record<string, Function>} T
 * @param {string | number} folioId
 * @param {T} actions
 * @returns {T}
 */
export function useOfflineFolioGuard(folioId, actions) {
  const addToast = useToastStore((s) => s.addToast)
  const t = useI18nStore((s) => s.t)
  const deps = Object.values(actions)
  return useMemo(() => {
    const onBlocked = () => addToast(t('desp.validar.offlineRequiresConnection'), 'warning')
    return Object.fromEntries(
      Object.entries(actions).map(([name, fn]) => [name, guardServerAction(folioId, fn, onBlocked)]),
    )
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folioId, addToast, t, ...deps])
}
