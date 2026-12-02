import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { importSessionFilterClauses } from '../modules/wms/utils/surtidoImportFilters.js'
import { SURTIDO_COUNT_QUERY } from '../modules/wms/utils/surtidoLimits.js'

const wms = readFileSync(new URL('../modules/wms/routes/wms.routes.js', import.meta.url), 'utf8')
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8')

describe('importSessionFilterClauses', () => {
  it('adds nothing without imported=1', () => {
    expect(importSessionFilterClauses({})).toEqual([])
    expect(importSessionFilterClauses({ imported: '0' })).toEqual([])
  })

  it('imported=1 matches created sessions and sessions that only got imported events', () => {
    const [clause] = importSessionFilterClauses({ imported: '1' })
    expect(clause).toContain('s.import_batch_id IS NOT NULL')
    expect(clause).toContain('pe_imp.import_batch_id IS NOT NULL')
    expect(clause).toContain('pe_imp.tenant_id = s.tenant_id')
  })
})

describe('capture routes wiring', () => {
  it('keeps the plan limit query text unchanged and shared', () => {
    expect(SURTIDO_COUNT_QUERY).toBe("SELECT COUNT(*) FROM pick_order_tracking WHERE tenant_id = $1 AND created_at >= date_trunc('month', now())")
    expect(wms).not.toMatch(/const SURTIDO_COUNT_QUERY =/)
    expect(wms).toContain("import { SURTIDO_COUNT_QUERY } from '../utils/surtidoLimits.js'")
  })

  it('the scan-sessions listing uses the import filter and searches the reference', () => {
    expect(wms).toContain('importSessionFilterClauses(req.query)')
    expect(wms).toContain('s.import_reference ILIKE')
  })

  it('mounts the importer before the catch-all wmshub router', () => {
    const importAt = server.indexOf("app.use('/api/wmshub/surtido-import'")
    expect(importAt).toBeGreaterThan(-1)
    expect(importAt).toBeLessThan(server.indexOf("app.use('/api/wmshub', "))
    expect(server).toMatch(/surtido-import'.*moduleGuard\('surtido'\)/)
  })
})

it('matches an appended historical scan in the range without changing its session start', async () => {
  const { importSessionDateClause } = await import('../modules/wms/utils/surtidoImportFilters.js')
  const { clause, params } = importSessionDateClause(
    { fecha_inicio: '2026-12-01', fecha_fin: '2026-12-02' }, 'America/Mexico_City', 3,
  )
  expect(params).toEqual(['2026-12-01', '2026-12-02'])
  expect(clause).toContain("(s.started_at AT TIME ZONE 'America/Mexico_City')::DATE >= $3")
  expect(clause).toContain("pe_dates.tenant_id = s.tenant_id AND pe_dates.import_batch_id IS NOT NULL")
  expect(clause).toContain("(pe_dates.scanned_at AT TIME ZONE 'America/Mexico_City')::DATE <= $4")
})
