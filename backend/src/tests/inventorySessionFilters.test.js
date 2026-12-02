import { describe, it, expect } from 'vitest'
import { buildInventorySessionFilters } from '../modules/wms/utils/inventorySessionFilters.js'

const build = (query) => buildInventorySessionFilters({ tenantId: 't-1', query, tz: 'America/Mexico_City' })

describe('buildInventorySessionFilters', () => {
  it('filters saved sessions of the tenant by default', () => {
    expect(build({})).toEqual({ where: "s.tenant_id = $1 AND s.status = 'saved'", params: ['t-1'] })
  })

  it('adds the imported filter only for imported=1', () => {
    expect(build({ imported: '1' }).where).toContain('s.import_batch_id IS NOT NULL')
    expect(build({ imported: 1 }).where).toContain('s.import_batch_id IS NOT NULL')
    for (const imported of ['0', 'true', '', undefined]) {
      expect(build({ imported }).where).not.toContain('import_batch_id')
    }
  })

  it('searches the import reference with q', () => {
    const { where, params } = build({ q: ' ABC ' })
    const [, index] = where.match(/COALESCE\(s\.import_reference, ''\) ILIKE \$(\d+)/)
    expect(params[Number(index) - 1]).toBe('%ABC%')
    expect(where).toContain('s.tarima_code ILIKE $2')
    expect(where).toContain('u2.nombre_completo ILIKE')
    expect(where).toContain("COALESCE(s.notes, '') ILIKE")
  })

  it('keeps the type and date filters with consistent placeholders', () => {
    const { where, params } = build({ scan_type: 'unificado', date_from: '2026-01-01', date_to: '2026-01-31' })
    expect(where).toContain('s.scan_type = $2')
    expect(where).toMatch(/>= \$3/)
    expect(where).toMatch(/<= \$4/)
    expect(params).toEqual(['t-1', 'unificado', '2026-01-01', '2026-01-31'])
    expect(build({ scan_type: 'otro' }).params).toEqual(['t-1'])
  })
})
