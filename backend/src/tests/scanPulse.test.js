import { describe, it, expect, vi } from 'vitest'
import { readValidationPulse, VALIDATION_PULSE_SQL } from '../modules/recepcion/utils/validationPulse.js'
import { readFolioScansPulse, FOLIO_SCANS_PULSE_SQL } from '../modules/despacho/utils/folioScansPulse.js'

describe('readValidationPulse', () => {
  it('scopes by tenant and order and leaves out the viewer own work', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [{ lines_n: 3, lines_digest: '11', events_n: 5, events_digest: '-22' }] })
    await readValidationPulse(tQuery, { tenantId: 't1', orderId: 'o1', userId: 7 })

    const [sql, params] = tQuery.mock.calls[0]
    expect(params).toEqual(['t1', 'o1', 7])
    expect(sql).toBe(VALIDATION_PULSE_SQL)
    expect(sql).toMatch(/validated_by\s*<>\s*\$3/)
    expect(sql).toMatch(/scanned_by IS DISTINCT FROM \$3/)
    expect(sql).toMatch(/resultado\s*=\s*'correcto'/)
  })

  it('also watches what validating never changes: line content, notes, non-validation states and the order state', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [] })
    await readValidationPulse(tQuery, { tenantId: 't1', orderId: 'o1', userId: 7 })
    const [sql] = tQuery.mock.calls[0]
    expect(sql).toMatch(/x\.notas/)
    expect(sql).toMatch(/IN \('validada', 'pendiente'\) THEN NULL ELSE x\.estado_validacion/)
    expect(sql).toMatch(/FROM inbound_orders x/)
    expect(sql).toMatch(/x\.estado, x\.validation_config/)
    // the order counters move on every own scan and must stay out of the digest
    expect(sql).not.toMatch(/cajas_validadas/)
    // the validation columns themselves are not part of the content part
    expect(sql).not.toMatch(/concat_ws\('\|',[^)]*validated_at/)
  })

  it('returns counts as numbers and digests as strings', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [{ lines_n: '3', lines_digest: '123456789012345678901', events_n: 5, events_digest: '-9' }] })
    const pulse = await readValidationPulse(tQuery, { tenantId: 't1', orderId: 'o1', userId: 7 })
    expect(pulse).toEqual({
      lines: { n: 3, digest: '123456789012345678901' },
      events: { n: 5, digest: '-9' },
    })
  })

  it('answers zeros for an order with nothing recorded', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [] })
    const pulse = await readValidationPulse(tQuery, { tenantId: 't1', orderId: 'o1', userId: 7 })
    expect(pulse).toEqual({ lines: { n: 0, digest: '0' }, events: { n: 0, digest: '0' } })
  })

  it('lets a database failure reach the caller instead of hiding it as "no changes"', async () => {
    const tQuery = vi.fn().mockRejectedValue(new Error('db down'))
    await expect(readValidationPulse(tQuery, { tenantId: 't1', orderId: 'o1', userId: 7 })).rejects.toThrow('db down')
  })
})

describe('readFolioScansPulse', () => {
  it('scopes by tenant and folio and leaves out the viewer own scans', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [{ n: 2, digest: '5' }] })
    await readFolioScansPulse(tQuery, { tenantId: 't1', folioId: 'f1', userId: 9 })

    const [sql, params] = tQuery.mock.calls[0]
    expect(params).toEqual(['t1', 'f1', 9])
    expect(sql).toBe(FOLIO_SCANS_PULSE_SQL)
    expect(sql).toMatch(/validated_by IS DISTINCT FROM \$3/)
  })

  it('returns the count as a number and the digest as a string', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [{ n: '12', digest: '144037404437138406772' }] })
    expect(await readFolioScansPulse(tQuery, { tenantId: 't1', folioId: 'f1', userId: 9 }))
      .toEqual({ n: 12, digest: '144037404437138406772' })
  })

  it('answers zeros for an empty folio', async () => {
    const tQuery = vi.fn().mockResolvedValue({ rows: [] })
    expect(await readFolioScansPulse(tQuery, { tenantId: 't1', folioId: 'f1', userId: 9 }))
      .toEqual({ n: 0, digest: '0' })
  })
})
