import { describe, it, expect, vi } from 'vitest'
import { makeAbortingClient } from './helpers/abortingClient.js'
import { nextFolioNumero, insertFolioWithNumero } from '../modules/despacho/utils/folioNumero.js'

const NOW = new Date('2026-12-02T03:00:00Z') // 2026-12-01 21:00 en Mexico, 2026-12-02 en UTC

// Formula original de la captura (folios.routes.js antes de extraerla).
async function legacyGenerate(runQuery, tenantId, tz, now) {
  const dateStr = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now).replace(/-/g, '')
  const countRes = await runQuery(
    `SELECT COUNT(*) FROM dispatch_folios
     WHERE tenant_id = $1 AND folio_numero LIKE $2`,
    [tenantId, `DSP-${dateStr}-%`]
  )
  return `DSP-${dateStr}-${String(parseInt(countRes.rows[0].count) + 1).padStart(2, '0')}`
}

describe('nextFolioNumero', () => {
  it.each([['America/Mexico_City', 'DSP-20261201-08'], ['Asia/Shanghai', 'DSP-20261202-08']])(
    'gives the same number as the capture formula in %s', async (tz, expected) => {
      const runQuery = vi.fn(async () => ({ rows: [{ count: '7' }] }))
      const next = await nextFolioNumero(runQuery, { tenantId: 't1', tz, now: NOW })
      expect(next).toBe(expected)
      expect(next).toBe(await legacyGenerate(runQuery, 't1', tz, NOW))
      expect(runQuery.mock.calls[0][1]).toEqual(['t1', `${expected.slice(0, -2)}%`])
    }
  )

  it('pads to two digits and grows past 99', async () => {
    const at = (count) => nextFolioNumero(async () => ({ rows: [{ count }] }), { tenantId: 't1', tz: 'America/Mexico_City', now: NOW })
    expect(await at('0')).toBe('DSP-20261201-01')
    expect(await at('99')).toBe('DSP-20261201-100')
  })

  it('after a collision (attempt above 0) continues from the highest number in use', async () => {
    const runQuery = vi.fn(async (sql) => ({ rows: [sql.includes('MAX(') ? { max_seq: 12 } : { count: '3' }] }))
    expect(await nextFolioNumero(runQuery, { tenantId: 't1', tz: 'America/Mexico_City', now: NOW, attempt: 1 })).toBe('DSP-20261201-13')
  })
})

describe('insertFolioWithNumero', () => {
  const SQL = 'INSERT INTO dispatch_folios (folio_numero, tenant_id) VALUES ($1, $2) RETURNING id, folio_numero'
  const args = { tenantId: 't1', tz: 'America/Mexico_City', now: NOW, sql: SQL, values: ['t1'] }

  // Cada INSERT fallido deja la transaccion abortada, como PostgreSQL tras un 23505.
  const collidingHandler = (collisions, code = '23505') => {
    const remaining = { value: collisions }
    return (text, params, state) => {
      if (text.includes('folio_numero LIKE')) return { rows: [{ count: '0', max_seq: 20 }] }
      if (!text.includes('INSERT INTO dispatch_folios')) return null
      if (remaining.value > 0) {
        remaining.value -= 1
        state.aborted = true
        throw Object.assign(new Error('duplicate key'), { code })
      }
      return { rows: [{ id: 'f1', folio_numero: params[0] }] }
    }
  }
  const countOf = (state, prefix) => state.log.filter((q) => q.startsWith(prefix)).length

  it('retries after a unique violation under a savepoint (an aborted transaction would reject everything else)', async () => {
    const { client, state } = makeAbortingClient({ handlers: [collidingHandler(2)] })
    state.seq = 20 // el cliente falso contesta MAX(CAST...) con este valor
    const row = await insertFolioWithNumero(client, args)
    expect(row).toEqual({ id: 'f1', folio_numero: 'DSP-20261201-21' })
    expect(countOf(state, 'SAVEPOINT')).toBe(3)
    expect(countOf(state, 'ROLLBACK TO SAVEPOINT')).toBe(2)
    expect(countOf(state, 'RELEASE')).toBe(3)
  })

  it('rethrows the unique violation after 5 attempts', async () => {
    const { client, state } = makeAbortingClient({ handlers: [collidingHandler(99)] })
    await expect(insertFolioWithNumero(client, args)).rejects.toMatchObject({ code: '23505' })
    expect(countOf(state, 'SAVEPOINT')).toBe(5)
  })

  it('rethrows other errors immediately', async () => {
    const { client, state } = makeAbortingClient({ handlers: [collidingHandler(99, '23502')] })
    await expect(insertFolioWithNumero(client, args)).rejects.toMatchObject({ code: '23502' })
    expect(countOf(state, 'SAVEPOINT')).toBe(1)
  })
})
