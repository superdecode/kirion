import { describe, it, expect, vi } from 'vitest'
import { nextAnormalidadFolio, insertWithFolio } from '../modules/anormalidades/utils/folio.js'

const fakeQuery = (rows) => vi.fn(async () => ({ rows }))

describe('nextAnormalidadFolio', () => {
  it('takes the day from the database in Mexico City time, never from the server clock', async () => {
    // At 19:00 in Mexico City a UTC server already reads tomorrow's date.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-02T01:00:00Z'))
    const tQuery = fakeQuery([{ day: '20261201', seq: 12 }])
    const folio = await nextAnormalidadFolio(tQuery, 'tenant-1')
    vi.useRealTimers()
    expect(folio).toBe('INC-20261201-0012')
    const sql = tQuery.mock.calls[0][0]
    expect(sql).toContain("AT TIME ZONE 'America/Mexico_City'")
    expect(tQuery.mock.calls[0][1]).toEqual(['tenant-1'])
  })

  it('numbers after the highest existing folio of that day, not after the row count', async () => {
    const tQuery = fakeQuery([{ day: '20261201', seq: 12 }])
    await nextAnormalidadFolio(tQuery, 't')
    const sql = tQuery.mock.calls[0][0]
    expect(sql).toMatch(/MAX\(/i)
    expect(sql).not.toMatch(/COUNT\(/i)
    expect(sql).toContain('tenant_id = $1')
  })

  it('pads the sequence to four digits', async () => {
    expect(await nextAnormalidadFolio(fakeQuery([{ day: '20260105', seq: 7 }]), 't')).toBe('INC-20260105-0007')
  })
})

describe('insertWithFolio', () => {
  const unique = () => Object.assign(new Error('duplicate key value violates unique constraint "anormalidades_tenant_id_folio_key"'), { code: '23505' })

  it('retries under a savepoint when the folio collides, so the transaction survives', async () => {
    const log = []
    let attempt = 0
    const tQuery = vi.fn(async (sql, params) => {
      log.push(sql.trim().split('\n')[0].slice(0, 40))
      if (/SELECT[\s\S]*MAX\(/i.test(sql)) return { rows: [{ day: '20261201', seq: 12 + attempt }] }
      if (/INSERT INTO anormalidades/i.test(sql)) {
        attempt += 1
        if (attempt === 1) throw unique()
        return { rows: [{ id: 'new-id' }] }
      }
      return { rows: [] }
    })
    const id = await insertWithFolio(tQuery, 't', (folio) => ({ sql: 'INSERT INTO anormalidades (folio) VALUES ($1) RETURNING id', params: [folio] }), { savepoint: true })
    expect(id).toBe('new-id')
    expect(log.some((l) => l.startsWith('ROLLBACK TO SAVEPOINT'))).toBe(true)
    // Any statement after the failed insert without the rollback would hit an aborted transaction.
    const failedAt = log.findIndex((l) => l.startsWith('INSERT'))
    expect(log[failedAt + 1]).toMatch(/^ROLLBACK TO SAVEPOINT/)
  })

  it('retries without savepoint statements when each query is its own statement', async () => {
    let attempt = 0
    const tQuery = vi.fn(async (sql) => {
      if (/MAX\(/i.test(sql)) return { rows: [{ day: '20261201', seq: 3 + attempt }] }
      if (/INSERT INTO anormalidades/i.test(sql)) {
        attempt += 1
        if (attempt === 1) throw unique()
        return { rows: [{ id: 'ok' }] }
      }
      return { rows: [] }
    })
    expect(await insertWithFolio(tQuery, 't', (folio) => ({ sql: 'INSERT INTO anormalidades (folio) VALUES ($1) RETURNING id', params: [folio] }))).toBe('ok')
    expect(tQuery.mock.calls.some(([sql]) => /SAVEPOINT/i.test(sql))).toBe(false)
  })

  it('gives up after three collisions and rethrows', async () => {
    const tQuery = vi.fn(async (sql) => {
      if (/MAX\(/i.test(sql)) return { rows: [{ day: '20261201', seq: 1 }] }
      if (/INSERT INTO anormalidades/i.test(sql)) throw unique()
      return { rows: [] }
    })
    await expect(insertWithFolio(tQuery, 't', (folio) => ({ sql: 'INSERT INTO anormalidades (folio) VALUES ($1)', params: [folio] }))).rejects.toThrow(/duplicate key/)
  })

  it('does not swallow other errors', async () => {
    const tQuery = vi.fn(async (sql) => {
      if (/MAX\(/i.test(sql)) return { rows: [{ day: '20261201', seq: 1 }] }
      if (/INSERT INTO anormalidades/i.test(sql)) throw new Error('boom')
      return { rows: [] }
    })
    await expect(insertWithFolio(tQuery, 't', () => ({ sql: 'INSERT INTO anormalidades', params: [] }))).rejects.toThrow('boom')
  })
})
