import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// The offline store pulled in by the service needs a working localStorage in node.
vi.hoisted(() => {
  const mem = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)) },
      removeItem: (k) => { mem.delete(k) },
    },
  })
})

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('../../WmsHub/services/googleSheetsService', () => ({
  getOutboundList: vi.fn(), findOrderByBarcode: vi.fn(), findAllOrdersByBarcode: vi.fn(),
}))

import api from '../../../core/services/api'
import { previewDespachoImport, commitDespachoImport, getFolios } from './despachoService'

const payload = { rows: [{ row: 2 }], file_name: 'a.xlsx' }

beforeEach(() => vi.resetAllMocks())

describe('despacho import services', () => {
  it('posts the preview with a long timeout and unwraps data', async () => {
    api.post.mockResolvedValue({ data: { success: true, data: { groups: [] } } })
    await expect(previewDespachoImport(payload)).resolves.toEqual({ groups: [] })
    expect(api.post).toHaveBeenCalledWith('/despacho/folios/import/preview', payload, { timeout: 120000 })
  })

  it('posts the commit with a long timeout and unwraps data', async () => {
    api.post.mockResolvedValue({ data: { success: true, data: { batch_id: 'b', created: [], rejected: [] } } })
    await expect(commitDespachoImport(payload)).resolves.toEqual({ batch_id: 'b', created: [], rejected: [] })
    expect(api.post).toHaveBeenCalledWith('/despacho/folios/import/commit', payload, { timeout: 120000 })
  })

  it('lets the listing carry the imported filter straight to the server', async () => {
    api.get.mockResolvedValue({ data: { folios: [] } })
    await getFolios({ imported: 1 })
    expect(api.get.mock.calls[0][1].params.imported).toBe(1)
  })
})
