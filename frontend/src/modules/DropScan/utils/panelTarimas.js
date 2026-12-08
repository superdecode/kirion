/**
 * Merge the side-panel pallet list (server data, fetched only while online) with the
 * pallets of the open tabs, whose counts are updated locally on every scan.
 *
 * Offline, the server list stays frozen: the active pallet kept its old guide count
 * and a pallet created offline was missing entirely. Local counts only ever raise
 * the server count, never lower it.
 *
 * @param {Array<{id: string|number, cantidad_guias?: number}>} serverTarimas
 * @param {Array<{tarima?: {id: string|number, cantidad_guias?: number}|null}>} tabs
 */
export function mergePanelTarimas(serverTarimas, tabs) {
  const localById = new Map()
  for (const tab of tabs || []) {
    if (tab?.tarima?.id != null) localById.set(String(tab.tarima.id), tab.tarima)
  }

  const seen = new Set()
  const merged = (serverTarimas || []).filter(Boolean).map((pallet) => {
    seen.add(String(pallet.id))
    const local = localById.get(String(pallet.id))
    if (!local) return pallet
    return { ...pallet, cantidad_guias: Math.max(Number(pallet.cantidad_guias) || 0, Number(local.cantidad_guias) || 0) }
  })

  for (const [id, local] of localById) {
    if (seen.has(id)) continue
    merged.push({ estado: 'EN_PROCESO', ...local, cantidad_guias: Number(local.cantidad_guias) || 0 })
  }
  return merged
}
