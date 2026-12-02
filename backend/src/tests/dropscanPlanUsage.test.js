import { describe, it, expect, vi } from 'vitest'
import { findPlanUsage } from '../modules/dropscan/utils/dropscanImportData.js'

const runner = (limit, used = 7) => vi.fn(async (sql) => {
  if (sql.includes('guide_limit')) return { rows: [{ guide_limit: limit }] }
  if (sql.includes('COUNT(*)')) return { rows: [{ count: String(used) }] }
  return { rows: [] }
})

describe('findPlanUsage', () => {
  it('does not count the month guias when the plan has no limit', async () => {
    const run = runner(null)
    expect(await findPlanUsage(run, 't1')).toEqual({ limit: null, used: 0 })
    expect(run.mock.calls.some(([sql]) => sql.includes('COUNT(*)'))).toBe(false)
  })

  it('counts the month guias when the plan has a limit', async () => {
    const run = runner(100, 7)
    expect(await findPlanUsage(run, 't1')).toEqual({ limit: 100, used: 7 })
    expect(run.mock.calls.filter(([sql]) => sql.includes('COUNT(*)'))).toHaveLength(1)
  })
})
