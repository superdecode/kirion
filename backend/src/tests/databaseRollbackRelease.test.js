import { describe, it, expect, vi, beforeEach } from 'vitest'

const TENANT = '11111111-1111-4111-8111-111111111111'
let client

vi.mock('pg', () => {
  class Pool {
    on() {}
    connect() { return Promise.resolve(client) }
    query() { return Promise.resolve({ rows: [] }) }
  }
  return { default: { Pool, types: { setTypeParser: () => {} } } }
})

function makeClient(failOn) {
  return {
    release: vi.fn(),
    query: vi.fn(async (sql) => {
      const hit = failOn.find(f => String(sql).startsWith(f.sql))
      if (hit) throw Object.assign(new Error(hit.msg), { code: hit.code })
    }),
  }
}

beforeEach(() => { vi.resetModules() })

describe('tenantQuery client release', () => {
  it('destroys the client when ROLLBACK fails', async () => {
    client = makeClient([
      { sql: 'SELECT', msg: 'boom', code: '42P01' },
      { sql: 'ROLLBACK', msg: 'dead', code: 'ECONNRESET' },
    ])
    const { tenantQuery } = await import('../config/database.js')
    await expect(tenantQuery(TENANT, 'SELECT 1')).rejects.toThrow('boom')
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it('destroys the client on a timeout-class error even if ROLLBACK succeeds', async () => {
    client = makeClient([{ sql: 'SELECT', msg: 'Query read timeout', code: 'ETIMEDOUT' }])
    const { tenantQuery } = await import('../config/database.js')
    await expect(tenantQuery(TENANT, 'SELECT 1')).rejects.toThrow()
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it('returns a healthy client to the pool after an ordinary SQL error', async () => {
    client = makeClient([{ sql: 'SELECT', msg: 'bad sql', code: '42601' }])
    const { tenantQuery } = await import('../config/database.js')
    await expect(tenantQuery(TENANT, 'SELECT 1')).rejects.toThrow('bad sql')
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(false)
  })
})

describe('tenantTransaction client release', () => {
  it('destroys the client when ROLLBACK fails and releases exactly once', async () => {
    client = makeClient([{ sql: 'ROLLBACK', msg: 'dead', code: 'ECONNRESET' }])
    const { tenantTransaction } = await import('../config/database.js')
    await expect(tenantTransaction(TENANT, async () => { throw new Error('cb failed') })).rejects.toThrow('cb failed')
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it('releases normally on success', async () => {
    client = makeClient([])
    const { tenantTransaction } = await import('../config/database.js')
    await tenantTransaction(TENANT, async () => 'ok')
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith()
  })
})

describe('guardTransactionRelease', () => {
  const mk = (failRollback = false) => ({
    release: vi.fn(),
    query: vi.fn(async (sql) => {
      if (failRollback && /^ROLLBACK/.test(sql)) throw new Error('dead')
    }),
  })
  const tick = () => new Promise(r => setTimeout(r, 0))

  it('rolls back an unfinished transaction before releasing', async () => {
    const raw = mk()
    const { guardTransactionRelease } = await import('../config/database.js')
    const c = guardTransactionRelease(raw)
    await c.query('SELECT 1')
    c.release()
    await tick()
    expect(raw.query).toHaveBeenLastCalledWith('ROLLBACK')
    expect(raw.release).toHaveBeenCalledTimes(1)
    expect(raw.release).toHaveBeenCalledWith()
  })

  it('does not roll back after COMMIT', async () => {
    const raw = mk()
    const { guardTransactionRelease } = await import('../config/database.js')
    const c = guardTransactionRelease(raw)
    await c.query('COMMIT')
    c.release()
    expect(raw.query).toHaveBeenCalledTimes(1)
    expect(raw.release).toHaveBeenCalledTimes(1)
  })

  it('does not roll back after an explicit ROLLBACK, but does after a new BEGIN', async () => {
    const raw = mk()
    const { guardTransactionRelease } = await import('../config/database.js')
    const c = guardTransactionRelease(raw)
    await c.query('ROLLBACK')
    await c.query('BEGIN')
    c.release()
    await tick()
    expect(raw.query).toHaveBeenLastCalledWith('ROLLBACK')
  })

  it('destroys the client when the safety ROLLBACK fails', async () => {
    const raw = mk(true)
    const { guardTransactionRelease } = await import('../config/database.js')
    const c = guardTransactionRelease(raw)
    c.release()
    await tick()
    expect(raw.release).toHaveBeenCalledWith(true)
  })

  it('releases once even if called twice', async () => {
    const raw = mk()
    const { guardTransactionRelease } = await import('../config/database.js')
    const c = guardTransactionRelease(raw)
    await c.query('COMMIT')
    c.release()
    c.release()
    expect(raw.release).toHaveBeenCalledTimes(2)
  })
})
