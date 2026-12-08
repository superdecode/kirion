import { describe, expect, it } from 'vitest'
import { MULTIPLE_UBICACION_LABEL, sessionUbicacionSummarySql, ORDER_UBICACION_AGGREGATE_SQL } from '../modules/wms/utils/ubicacionSummary.js'

describe('ubicacionSummary', () => {
  it('builds a subquery bound to the given placeholders', () => {
    const sql = sessionUbicacionSummarySql('$3', '$4')
    expect(sql).toContain('session_id = $3 AND tenant_id = $4')
    expect(sql).toContain(`'${MULTIPLE_UBICACION_LABEL}'`)
    expect(sql).toContain("scan_result = 'ok'")
  })

  it('aggregates across sessions with the same label', () => {
    expect(ORDER_UBICACION_AGGREGATE_SQL).toContain(`'${MULTIPLE_UBICACION_LABEL}'`)
  })
})
