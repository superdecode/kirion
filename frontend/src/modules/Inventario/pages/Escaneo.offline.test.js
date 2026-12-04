import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getTimeBounds } from '../utils/timeBounds'

const storage = new Map()
vi.stubGlobal('navigator', { onLine: false })
vi.stubGlobal('localStorage', {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
})
const { useOfflineStore } = await import('../../../core/stores/offlineStore')
const { useInventarioStore } = await import('../stores/inventarioStore')
const source = readFileSync(new URL('./Escaneo.jsx', import.meta.url), 'utf8')
const queueKey = 'wms-offline-queue'
const saveVars = { ubicacionId: 42 }
const saveInventorySession = vi.fn()
const getUbicacionActivity = vi.fn()
const expectedQueue = [expect.objectContaining({
  type: 'inventario_session',
  payload: {
    scan_type: 'unificado', ubicacion_id: 42, tarima_code: null, origin_location: 'ORIGEN',
    scans: [{
      scanned_code: 'CAJA-01', normalized_code: 'CAJA-01', code2: null,
      was_swapped: false, scan_status: 'ok', sku: 'SKU-1', product_name: 'Producto',
      cell_no: 'A-01', scanned_at: '2026-12-03T12:00:00.000Z', group_assignment: 'unificado',
    }],
  },
})]

let client

beforeEach(() => {
  vi.clearAllMocks()
  storage.clear()
  onlineManager.setOnline(false)
  useOfflineStore.setState({ status: 'offline', moduleQueue: [] })
  useInventarioStore.setState({
    activeTabId: 'draft-1',
    tabs: [{
      id: 'draft-1', scanType: 'unificado', createdAt: '2026-12-03T12:00:00.000Z',
      items: [{
        code: 'CAJA-01', status: 'ok', sku: 'SKU-1', product: 'Producto',
        location: 'A-01', ts: Date.parse('2026-12-03T12:00:00.000Z'),
      }],
    }],
  })
  client = new QueryClient()
})

afterEach(() => {
  client.clear()
  onlineManager.setOnline(true)
})

function pageSaveFlow() {
  // Execute the page's save callbacks with real Query observers and stores.
  // Rendering the scanner, timers and modals is unnecessary for these callbacks.
  const save = source.slice(source.indexOf('  const buildSavePayload ='), source.indexOf('  // Clears the scanned boxes'))
  const check = source.slice(source.indexOf('  const checkUbicacionMut ='), source.indexOf('  const createUbicacionMut ='))
  return runInNewContext(`${save}\n${check}\n({ requestSave, saveSessionMut })`, {
    useCallback: (callback) => callback,
    useMutation: (options) => new MutationObserver(client, options),
    useOfflineStore,
    useInventarioStore,
    activeTabId: 'draft-1',
    ubicacionId: null,
    originLocation: 'ORIGEN',
    getTimeBounds,
    finishSave: vi.fn(),
    saveInventorySession,
    getUbicacionActivity,
  })
}

it('checks the location and queues a save while the browser is offline', async () => {
  const { requestSave } = pageSaveFlow()
  requestSave(saveVars)

  const [locationCheck] = client.getMutationCache().getAll()
  expect(locationCheck.state.isPaused).toBe(false)
  await vi.waitFor(() => expect(useOfflineStore.getState().moduleQueue).toEqual(expectedQueue))
  expect(locationCheck.state.data).toMatchObject({ activity: null })
  expect(getUbicacionActivity).not.toHaveBeenCalled()
  expect(saveInventorySession).not.toHaveBeenCalled()
})

it('queues a direct save offline and restores the submitted boxes after reload', async () => {
  const { saveSessionMut } = pageSaveFlow()
  const submitted = saveSessionMut.mutate(saveVars)

  expect(saveSessionMut.getCurrentResult().isPaused).toBe(false)
  await expect(submitted).resolves.toEqual({ queuedOffline: true })
  expect(saveInventorySession).not.toHaveBeenCalled()

  const persistedQueue = storage.get(queueKey)
  useOfflineStore.setState({ moduleQueue: [] })
  storage.set(queueKey, persistedQueue)
  await useOfflineStore.persist.rehydrate()
  expect(useOfflineStore.getState().moduleQueue).toEqual(expectedQueue)
})
