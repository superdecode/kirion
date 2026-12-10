import { describe, it, expect, vi } from 'vitest'
import { readStaleSheetSnapshot, STALE_SHEET_MAX_AGE_HOURS } from '../modules/wms/utils/sheetStaleSnapshot.js'

describe('readStaleSheetSnapshot', () => {
  it('only asks for snapshots written recently and within the size cap', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [] })
    await readStaleSheetSnapshot(tQuery, { pgKey: 'csv:proxy:abc', tenantId: 't1', maxBytes: 1_500_000 })

    const [sql, params] = tQuery.mock.calls[0]
    expect(sql).toMatch(/created_at\s*>/i)
    expect(sql).toMatch(/pg_column_size\(data\)\s*<=/i)
    expect(params).toEqual(['csv:proxy:abc', 't1', STALE_SHEET_MAX_AGE_HOURS, 1_500_000])
  })

  it('returns the stored data when a recent snapshot exists', async () => {
    const data = { text: 'a,b\n1,2', rowCount: 1 }
    const tQuery = vi.fn().mockResolvedValue({ rows: [{ data }] })
    const result = await readStaleSheetSnapshot(tQuery, { pgKey: 'k', tenantId: 't1', maxBytes: 10 })
    expect(result).toEqual(data)
  })

  it('returns null when nothing qualifies, so the caller reports the real fetch error', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [] })
    expect(await readStaleSheetSnapshot(tQuery, { pgKey: 'k', tenantId: 't1', maxBytes: 10 })).toBeNull()
  })

  it('returns null instead of throwing when the lookup itself fails', async () => {
    const tQuery = vi.fn().mockRejectedValue(new Error('db down'))
    expect(await readStaleSheetSnapshot(tQuery, { pgKey: 'k', tenantId: 't1', maxBytes: 10 })).toBeNull()
  })
})
