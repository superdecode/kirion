import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'

const storage = new Map()
vi.stubGlobal('navigator', { onLine: false })
vi.stubGlobal('localStorage', {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
})
const { useOfflineStore } = await import('../../../core/stores/offlineStore')
const source = readFileSync(new URL('./ValidacionRecepcion.jsx', import.meta.url), 'utf8')
const queueKey = 'wms-offline-queue'
const client = new QueryClient()
const pendingScan = {
  orderId: 'order-1', codigo_escaneado: 'CAJA-01', session_id: null,
  tarimas_enabled: false, ubicacion: 'A-01', local_id: 'offline-123',
}

afterEach(() => {
  client.clear()
  onlineManager.setOnline(true)
})

it('updates a pending scan and persists the relocation while the browser is offline', async () => {
  onlineManager.setOnline(false)
  useOfflineStore.setState({ status: 'offline', moduleQueue: [] })
  useOfflineStore.getState().enqueueModule({
    type: 'recepcion_scan',
    payload: pendingScan,
  })

  // Run the page's relocation mutation through Query without mounting the scanner UI.
  const code = source.slice(source.indexOf('  const relocateUbicacionMut ='), source.indexOf('  const updateScanLocationMut ='))
  const relocateScanEvents = vi.fn()
  const mutation = runInNewContext(`${code}\nrelocateUbicacionMut`, {
    useMutation: (options) => new MutationObserver(client, options),
    useOfflineStore,
    id: 'order-1',
    relocateScanEvents,
    setHistory: vi.fn(),
    selectedUbicacion: 'A-01',
    editUbicacionModal: { from: 'A-01' },
    setSelectedUbicacion: vi.fn(),
    setEditUbicacionModal: vi.fn(),
    setEditUbicacionValue: vi.fn(),
    toast: { success: vi.fn() },
    t: (key) => key,
  })
  const submitted = mutation.mutate({ from: 'A-01', to: 'B-02' })

  expect(mutation.getCurrentResult().isPaused).toBe(false)
  await expect(submitted).resolves.toEqual({ offline: true, updated: 1 })
  expect(relocateScanEvents).not.toHaveBeenCalled()

  const persistedQueue = storage.get(queueKey)
  useOfflineStore.setState({ moduleQueue: [] })
  storage.set(queueKey, persistedQueue)
  await useOfflineStore.persist.rehydrate()
  expect(useOfflineStore.getState().moduleQueue).toEqual([
    expect.objectContaining({
      type: 'recepcion_scan',
      payload: { ...pendingScan, ubicacion: 'B-02' },
    }),
    expect.objectContaining({
      type: 'recepcion_relocate_ubicacion',
      payload: { orderId: 'order-1', from: 'A-01', to: 'B-02' },
    }),
  ])
})
