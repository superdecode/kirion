import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import React, { useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const data = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  })
  vi.stubGlobal('navigator', { onLine: true })
})

vi.mock('react', async (importOriginal) => ({ ...await importOriginal(), useEffect: vi.fn() }))
vi.mock('./surtidoService', () => ({
  createScanSession: vi.fn(), updateScanSession: vi.fn(),
  addScanEvent: vi.fn(), addManualScanEvent: vi.fn(),
}))
vi.mock('../../../core/services/offlineSync', () => ({
  syncOfflineQueue: async () => ({ synced: 0, failed: 0 }),
  syncModuleQueue: async () => ({ synced: 0, failed: 0 }),
}))
vi.mock('../../../core/hooks/usePendingItems', () => ({ usePendingItems: () => ({ total: 0 }) }))
vi.mock('../../../core/components/common/PendingItemsModal', () => ({ default: () => null }))

import ConnectionBanner from '../../../core/components/common/ConnectionBanner'
import { setCurrentOwnerGetter } from '../../../core/offline/currentOwner'
import { useOfflineStore } from '../../../core/stores/offlineStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { useSurtidoStore } from '../stores/surtidoStore'
import { addManualScanEvent, addScanEvent, createScanSession } from './surtidoService'
import * as surtidoSync from './surtidoSync'

const { syncSurtidoPendingQueue } = surtidoSync
const validationSource = readFileSync(new URL('../pages/Validacion.jsx', import.meta.url), 'utf8')

const tempId = 'offline-123'
const realId = 'server-session'
const owner = { tenantId: 'tenant', userId: 1 }
const create = { key: 'create', kind: 'create_session', tempSessionId: tempId, payload: { body: {} } }
const scan = (sessionId, result = 'ok', key = 'scan') => ({
  key, payload: { session_id: sessionId, scan_result: result, scanned_code: key, _dedupeKey: key },
})
const queue = (...items) => useSurtidoStore.setState({ pendingSync: items })

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('React', React)
  vi.stubGlobal('window', new EventTarget())
  setCurrentOwnerGetter(() => owner)
  useOfflineStore.setState({ status: 'online', addDeadLetter: vi.fn() })
  useToastStore.setState({ toasts: [] })
  useSurtidoStore.setState(useSurtidoStore.getInitialState())
})

afterEach(() => {
  setCurrentOwnerGetter(null)
})

async function runBannerSync(assertResult) {
  renderToStaticMarkup(React.createElement(ConnectionBanner))
  const cleanups = useEffect.mock.calls.map(([effect]) => effect())
  try {
    await vi.waitFor(assertResult)
  } finally {
    for (const cleanup of cleanups) cleanup?.()
  }
}

it('publishes the session remap when the banner starts replay without a callback', async () => {
  const observed = vi.fn()
  window.addEventListener('surtido:session-remap', ({ detail }) => observed(detail))
  createScanSession.mockResolvedValue({ data: { id: realId } })
  queue(create)

  let openSession = tempId
  const start = validationSource.indexOf('  useEffect(', validationSource.indexOf('const storageKey = SESSION_KEY(tabId)'))
  const end = validationSource.indexOf('  useEffect(', start + 1)
  const cleanup = runInNewContext(validationSource.slice(start, end), {
    useEffect: (effect) => effect(),
    window,
    resolveSurtidoSessionId: surtidoSync.resolveSurtidoSessionId,
    setSessionId: (update) => { openSession = update(openSession) },
  })
  try {
    await runBannerSync(() => {
      expect(useSurtidoStore.getState().pendingSync).toHaveLength(0)
      expect(observed.mock.calls).toEqual([[{ tempId, realId }]])
      expect(openSession).toBe(realId)
    })
  } finally {
    cleanup?.()
  }
})

it('replays a late scan with its real ID after restoring the persisted store', async () => {
  createScanSession.mockResolvedValue({ data: { id: realId } })
  addScanEvent.mockResolvedValue({ data: { scan_result: 'ok' } })
  queue(create)
  await syncSurtidoPendingQueue()

  const saved = localStorage.getItem('kirion-surtido')
  useSurtidoStore.setState(useSurtidoStore.getInitialState())
  localStorage.setItem('kirion-surtido', saved)
  await useSurtidoStore.persist.rehydrate()
  queue(scan(tempId))

  expect(await syncSurtidoPendingQueue()).toMatchObject({ synced: 1, rejected: 0, pending: 0 })
  expect(addScanEvent.mock.calls).toEqual([[scan(realId).payload]])
  expect(useOfflineStore.getState().addDeadLetter).not.toHaveBeenCalled()
})

it.each(['scan', 'manual'])('reports a queued %s downgraded by the server for reconciliation', async (kind) => {
  const observed = vi.fn()
  window.addEventListener('surtido:scan-degraded', ({ detail }) => observed(detail))
  const service = kind === 'manual' ? addManualScanEvent : addScanEvent
  service.mockResolvedValue({ data: { scan_result: 'duplicate' } })
  const item = { ...scan(realId), kind }
  queue(item)

  expect(await syncSurtidoPendingQueue()).toMatchObject({ synced: 0, rejected: 0, degraded: 1, pending: 0 })
  expect(observed.mock.calls).toEqual([[item.payload]])
  expect(useOfflineStore.getState().addDeadLetter).not.toHaveBeenCalled()
})

it.each([
  ['addEventMut', addScanEvent],
  ['addManualEventMut', addManualScanEvent],
])('submits %s under the real ID even from a stale render', async (mutation, service) => {
  createScanSession.mockResolvedValue({ data: { id: realId } })
  queue(create)
  await syncSurtidoPendingQueue()

  // Evaluate the page's actual mutation configuration without rendering the entire tab.
  const start = validationSource.indexOf(`const ${mutation} = useMutation(`)
  const end = validationSource.indexOf('    onSuccess:', start)
  const configuration = runInNewContext(`${validationSource.slice(start, end)}})\n${mutation}`, {
    useMutation: (value) => value,
    addScanEvent, addManualScanEvent, ...surtidoSync,
  })
  await configuration.mutationFn(scan(tempId).payload)

  expect(service.mock.calls).toEqual([[scan(realId).payload]])
})

it('warns from the banner only for a scan newly downgraded to duplicate', async () => {
  addScanEvent.mockResolvedValue({ data: { scan_result: 'duplicate' } })
  queue(scan(realId), scan(realId, 'duplicate', 'already-duplicate'))

  await runBannerSync(() => {
    const warnings = useToastStore.getState().toasts.filter(({ type }) => type === 'warning')
    expect(warnings).toEqual([expect.objectContaining({ message: expect.stringMatching(/^1 .*duplicad/i) })])
  })
})
