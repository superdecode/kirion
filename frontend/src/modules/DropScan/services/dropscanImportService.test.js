import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('../../../core/offline/cachedGet', () => ({ cachedGet: vi.fn() }))

import api from '../../../core/services/api'
import { previewDropscanImport, commitDropscanImport, getTarimas } from './dropscanService'

const payload = { rows: [{ row: 2 }], file_name: 'a.xlsx' }

beforeEach(() => vi.resetAllMocks())

describe('dropscan import services', () => {
  it('posts the preview with a long timeout and unwraps data', async () => {
    api.post.mockResolvedValue({ data: { success: true, data: { groups: [] } } })
    await expect(previewDropscanImport(payload)).resolves.toEqual({ groups: [] })
    expect(api.post).toHaveBeenCalledWith('/DropScan/tarimas/import/preview', payload, { timeout: 120000 })
  })

  it('posts the commit with a long timeout and unwraps data', async () => {
    api.post.mockResolvedValue({ data: { success: true, data: { batch_id: 'b', created: [], rejected: [] } } })
    await expect(commitDropscanImport(payload)).resolves.toEqual({ batch_id: 'b', created: [], rejected: [] })
    expect(api.post).toHaveBeenCalledWith('/DropScan/tarimas/import/commit', payload, { timeout: 120000 })
  })

  it('lets the listing carry the imported filter', async () => {
    api.get.mockResolvedValue({ data: { tarimas: [] } })
    await getTarimas({ imported: 1, estado: [] })
    expect(api.get.mock.calls[0][1].params.imported).toBe(1)
  })
})
