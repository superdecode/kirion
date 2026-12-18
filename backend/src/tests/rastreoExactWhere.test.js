import { describe, it, expect } from 'vitest'
import { buildDispatchScansExactWhere, buildPickBoxStatusExactWhere } from '../modules/inventory/routes/rastreo.routes.js'

const params = { exactParam: 2, compactParam: 3, baseParam: 4, partialParam: 5 }

// Postgres rejects a bound parameter that no part of the statement references with a type
// ("could not determine data type of parameter $N"), which turned exact searches into HTTP 500.
describe('rastreo exact-mode WHERE builders', () => {
  it.each([
    ['dispatch scans', buildDispatchScansExactWhere],
    ['pick box status', buildPickBoxStatusExactWhere],
  ])('%s references the compact and partial params and uses no ILIKE', (_name, build) => {
    const sql = build(params)
    expect(sql).toContain('$3')
    expect(sql).toMatch(/\$5::text\[\]/)
    expect(sql).not.toMatch(/ILIKE/i)
  })
})
