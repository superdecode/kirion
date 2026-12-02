import { describe, it, expect, vi, afterEach } from 'vitest'
import { generateTarimaCodigo } from '../modules/dropscan/utils/tarimaCodigo.js'

afterEach(() => vi.useRealTimers())

const clientWith = (maxSeq) => ({ query: vi.fn(async () => ({ rows: [{ max_seq: maxSeq }] })) })

describe('generateTarimaCodigo', () => {
  it('starts at 001 for the day when the tenant has no tarima yet', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-02T18:00:00Z') })
    const client = clientWith(null)
    expect(await generateTarimaCodigo(client, 'tenant-1')).toBe('TAR-20261202-001')
    const [sql, params] = client.query.mock.calls[0]
    expect(sql).toContain('tenant_id = $2')
    expect(params).toEqual(['TAR-20261202-%', 'tenant-1'])
  })

  it('continues the highest sequence of the day and pads to three digits', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-02T18:00:00Z') })
    expect(await generateTarimaCodigo(clientWith(9), 't')).toBe('TAR-20261202-010')
    expect(await generateTarimaCodigo(clientWith(1000), 't')).toBe('TAR-20261202-1001')
  })

  it('dates the code with the Mexico City day, like the capture', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-03T03:30:00Z') })
    expect(await generateTarimaCodigo(clientWith(null), 't')).toBe('TAR-20261202-001')
  })
})

describe('capture route', () => {
  it('imports the shared helper instead of defining its own copy', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../modules/dropscan/routes/scan.routes.js', import.meta.url), 'utf8')
    expect(source).toContain("import { insertTarimaWithCode } from '../utils/tarimaInsert.js'")
    expect(source).not.toMatch(/function generateTarimaCodigo/)
  })
})
