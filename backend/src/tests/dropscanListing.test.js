import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { importFilterClauses } from '../modules/dropscan/utils/tarimasImportFilters.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const tarimas = read('../modules/dropscan/routes/tarimas.routes.js')
const dashboard = read('../modules/dropscan/routes/dashboard.routes.js')
const server = read('../server.js')

describe('importFilterClauses', () => {
  it('adds nothing without filters', () => {
    expect(importFilterClauses({}, 4)).toEqual({ clauses: [], params: [] })
    expect(importFilterClauses({ imported: '0', referencia: '  ' }, 4)).toEqual({ clauses: [], params: [] })
  })

  it('filters imported tarimas with imported=1', () => {
    expect(importFilterClauses({ imported: '1' }, 4)).toEqual({ clauses: ['t.import_batch_id IS NOT NULL'], params: [] })
  })

  it('searches the import reference with the next parameter number', () => {
    const { clauses, params } = importFilterClauses({ referencia: ' Lote 7 ' }, 4)
    expect(clauses).toEqual(["COALESCE(t.import_reference, '') ILIKE $4"])
    expect(params).toEqual(['%Lote 7%'])
  })

  it('combines both filters', () => {
    const { clauses, params } = importFilterClauses({ imported: 1, referencia: 'x' }, 2)
    expect(clauses).toHaveLength(2)
    expect(params).toEqual(['%x%'])
  })
})

describe('tarimas listing', () => {
  it('returns the import mark and applies the filters', () => {
    expect(tarimas).toContain('t.import_batch_id, t.import_reference')
    expect(tarimas).toContain('importFilterClauses(req.query, paramCount + 1)')
  })

  it('never requires a scan session: sesiones_escaneo is only LEFT JOINed', () => {
    for (const source of [tarimas, dashboard]) {
      const joins = [...source.matchAll(/(\w+\s+)?JOIN\s+(LATERAL\s*\(|sesiones_escaneo)/g)]
      expect(joins.length).toBeGreaterThan(0)
      expect(joins.every((m) => (m[1] || '').trim() === 'LEFT')).toBe(true)
    }
  })

  it('does not borrow the operator name from an unrelated session for imported tarimas', () => {
    expect(tarimas.match(/WHERE t\.import_batch_id IS NULL AND \(tarima_actual_id = t\.id/g)).toHaveLength(3)
    expect(dashboard).toContain('ON t.import_batch_id IS NULL AND (s.tarima_actual_id = t.id')
  })
})

describe('server mounting', () => {
  it('mounts the import router before the tarimas router so :id routes cannot catch it', () => {
    const importLine = server.indexOf("app.use('/api/dropscan/tarimas/import'")
    const tarimasLine = server.indexOf("app.use('/api/dropscan/tarimas',")
    expect(importLine).toBeGreaterThan(-1)
    expect(importLine).toBeLessThan(tarimasLine)
    expect(server).toMatch(/\/api\/dropscan\/tarimas\/import', tenantContext, tenantDB, moduleGuard\('dropscan'\), dropscanImportRoutes/)
  })
})
