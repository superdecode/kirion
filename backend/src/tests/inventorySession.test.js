import { vi, describe, it, expect } from 'vitest'
import {
  tenantLockKey, dateKeyInTZ, isValidSectionCode, generateInventorySectionCode,
  generatedTarimaCode, normalizeInventoryScanBatch, prepareInventoryScanRows,
  insertInventoryScanRows, recordInventoryContribution, INV_SCAN_STATUSES,
} from '../modules/wms/utils/inventorySession.js'

const TZ = 'America/Mexico_City'
const makeClient = (rows = []) => ({ query: vi.fn().mockResolvedValue({ rows }) })

describe('tenantLockKey', () => {
  it('returns a stable non-negative signed 64-bit integer string', () => {
    const key = tenantLockKey('t', 'inventory-section')
    expect(key).toMatch(/^\d+$/)
    expect(BigInt(key) <= BigInt('0x7FFFFFFFFFFFFFFF')).toBe(true)
    expect(tenantLockKey('t', 'inventory-section')).toBe(key)
    expect(tenantLockKey('t', 'other')).not.toBe(key)
    expect(tenantLockKey('t')).toBe(tenantLockKey('t', ''))
  })
})

describe('section and tarima codes', () => {
  it('formats the date key in the given timezone', () => {
    expect(dateKeyInTZ('2026-12-02T03:00:00Z', TZ)).toBe('20261201')
    expect(dateKeyInTZ('not a date', TZ)).toMatch(/^\d{8}$/)
  })

  it('validates section codes', () => {
    expect(isValidSectionCode('SEC-20261201M03')).toBe(true)
    expect(isValidSectionCode('abc')).toBe(false)
    expect(isValidSectionCode(null)).toBe(false)
  })

  it('generates the next section code for the reference day', async () => {
    const client = makeClient([{ n: 4 }])
    const code = await generateInventorySectionCode(client, 't', TZ, '2026-12-01T18:00:00Z')
    expect(code).toBe('SEC-20261201M04')
    expect(client.query.mock.calls[0][1]).toEqual(['t', 'SEC-20261201M%'])
  })

  it('derives the tarima code from the section day', () => {
    expect(generatedTarimaCode('SEC-20261201M03', 0)).toBe('PAL-20261201-01')
    expect(generatedTarimaCode('abc', 11)).toMatch(/^PAL-\d{8}-12$/)
  })
})

describe('normalizeInventoryScanBatch', () => {
  it('reports the span of the batch without mutating the input', () => {
    const scans = [
      { code: 'A', scanned_at: '2026-12-01T18:00:10Z' },
      { code: 'B', scanned_at: '2026-12-01T18:00:00Z' },
    ]
    const result = normalizeInventoryScanBatch(scans)
    expect(result.startedAt).toBe('2026-12-01T18:00:00.000Z')
    expect(result.completedAt).toBe('2026-12-01T18:00:10.000Z')
    expect(result.activeSeconds).toBe(10)
    expect(result.normalizedScans[0].scanned_at).toBe('2026-12-01T18:00:10.000Z')
    expect(scans[0].scanned_at).toBe('2026-12-01T18:00:10Z')
  })

  it('stamps missing or invalid timestamps with a valid ISO date', () => {
    const { normalizedScans } = normalizeInventoryScanBatch([{}, { scanned_at: 'nope' }])
    for (const scan of normalizedScans) {
      expect(new Date(scan.scanned_at).toISOString()).toBe(scan.scanned_at)
    }
  })
})

describe('prepareInventoryScanRows', () => {
  it('accepts exactly the known scan statuses', () => {
    expect([...INV_SCAN_STATUSES]).toEqual(['ok', 'blocked', 'nowms'])
  })

  it('normalizes a scan and applies fallbacks', () => {
    const [row] = prepareInventoryScanRows(
      [{ raw: ' 123456/1 ', scan_status: ' ok ', sku: '  ' }],
      '2026-12-01T18:00:00.000Z'
    )
    expect(row).toMatchObject({
      scanned_code: '123456/1',
      normalized_code: '123456/1',
      scan_status: 'ok',
      code2: null,
      sku: null,
      product_name: null,
      cell_no: null,
      group_assignment: 'auto',
      scanned_at: '2026-12-01T18:00:00.000Z',
      was_swapped: false,
    })
  })

  it('rejects an unknown status naming the position', () => {
    expect(() => prepareInventoryScanRows([{ code: '123456/1', scan_status: 'x' }], null))
      .toThrow('Datos de escaneo inválidos en posición 1')
  })
})

describe('insertInventoryScanRows', () => {
  it('does nothing without rows', async () => {
    const client = makeClient()
    await insertInventoryScanRows(client, { sessionId: 's', tenantId: 't', rows: [] })
    expect(client.query).not.toHaveBeenCalled()
  })

  it('inserts every row in one statement with 13 params each', async () => {
    const client = makeClient()
    const row = { scanned_code: 'A1', normalized_code: 'A1', scan_status: 'ok' }
    await insertInventoryScanRows(client, {
      sessionId: 's', tenantId: 't', operatorId: 'o', rows: [row, row], fallbackAt: 'f',
    })
    const [sql, params] = client.query.mock.calls[0]
    expect(client.query).toHaveBeenCalledTimes(1)
    expect(sql).toContain('$26)')
    expect(params).toHaveLength(26)
    expect(params.slice(0, 13)).toEqual(
      ['s', 't', 'A1', 'A1', null, false, 'ok', null, null, null, 'auto', 'f', 'o']
    )
  })
})

describe('insertInventoryScanRows chunking', () => {
  it('splits big batches into statements of at most 1000 rows', async () => {
    const client = makeClient()
    const row = { scanned_code: 'A1', normalized_code: 'A1', scan_status: 'ok' }
    await insertInventoryScanRows(client, {
      sessionId: 's', tenantId: 't', rows: Array.from({ length: 2500 }, () => row), fallbackAt: 'f',
    })
    expect(client.query).toHaveBeenCalledTimes(3)
    expect(client.query.mock.calls.map(([, params]) => params.length / 13)).toEqual([1000, 1000, 500])
    // placeholders restart at $1 in every statement
    expect(client.query.mock.calls[2][0]).toContain('($1,')
  })
})

describe('recordInventoryContribution', () => {
  it('stores the next sequence and returns it', async () => {
    const client = makeClient([{ n: 3 }])
    const sequence = await recordInventoryContribution(client, {
      sessionId: 's', tenantId: 't', scansAdded: 2,
      firstScanAt: 'a', lastScanAt: 'b', activeSeconds: 5,
    })
    expect(sequence).toBe(3)
    expect(client.query.mock.calls[0][0]).toContain('session_id = $1 AND tenant_id = $2')
    expect(client.query.mock.calls[0][1]).toEqual(['s', 't'])
    expect(client.query.mock.calls[1][1]).toEqual(['t', 's', null, 3, 2, 'a', 'b', 5])
  })
})
