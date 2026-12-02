import { vi, describe, it, expect } from 'vitest'
import { makeAbortingClient } from './helpers/abortingClient.js'

vi.mock('../config/database.js', () => ({
  query: vi.fn(() => { throw new Error('sin base en pruebas') }),
  isDatabaseUnavailableError: () => false,
}))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, res, next) => next(),
  loadFullUser: (req, res, next) => next(),
  auditLog: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../shared/middleware/permissions.js', () => ({
  requirePermission: vi.fn(() => (req, res, next) => next()),
}))

const { insertTarimaWithCode } = await import('../modules/dropscan/utils/tarimaInsert.js')
const SQL = 'INSERT INTO tarimas (codigo, empresa_id) VALUES ($1, $2) RETURNING *'

describe('insertTarimaWithCode', () => {
  it('retries after a unique violation under a savepoint and regenerates the code', async () => {
    const { client, state } = makeAbortingClient({ collisions: 2 })
    const row = await insertTarimaWithCode(client, 't1', SQL, [7])
    expect(row.codigo).toMatch(/^TAR-\d{8}-\d{3}$/)
    expect(state.inserted).toHaveLength(1)
    expect(state.log.filter((q) => q.startsWith('ROLLBACK TO SAVEPOINT'))).toHaveLength(2)
    expect(state.log.filter((q) => q.startsWith('SAVEPOINT'))).toHaveLength(3)
    expect(state.log.filter((q) => q.startsWith('RELEASE'))).toHaveLength(1)
  })

  it('rethrows the unique violation after 5 attempts', async () => {
    const { client } = makeAbortingClient({ collisions: 9 })
    await expect(insertTarimaWithCode(client, 't1', SQL, [7])).rejects.toMatchObject({ code: '23505' })
  })

  it('rethrows other errors immediately', async () => {
    const client = { query: vi.fn(async (sql) => {
      if (sql.includes('INSERT')) throw Object.assign(new Error('boom'), { code: '23502' })
      return { rows: [{ max_seq: null }] }
    }) }
    await expect(insertTarimaWithCode(client, 't1', SQL, [7])).rejects.toMatchObject({ code: '23502' })
    expect(client.query.mock.calls.filter(([s]) => String(s).includes('INSERT'))).toHaveLength(1)
  })
})

describe('capture routes', () => {
  it('start-session survives a code collision (no aborted transaction)', async () => {
    const { default: router } = await import('../modules/dropscan/routes/scan.routes.js')
    const layer = router.stack.find((l) => l.route?.path === '/sessions/start')
    const handler = layer.route.stack[layer.route.stack.length - 1].handle
    const { client, state } = makeAbortingClient({
      collisions: 1,
      handlers: [(text) => {
        if (text.startsWith('SELECT id FROM configuraciones')) return { rows: [{ id: 1 }] }
        if (text.includes('guide_limit')) return { rows: [{ guide_limit: null }] }
        if (text.includes('INSERT INTO sesiones_escaneo')) return { rows: [{ id: 9 }] }
        return null
      }],
    })
    const req = {
      tenantId: 't1', user: { id: 5 }, body: { empresa_id: 1, canal_id: 2 }, tGetClient: async () => ({ ...client, release: vi.fn() }),
      tQuery: vi.fn(async () => ({ rows: [] })),
    }
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await handler(req, res)
    expect(res.status).toHaveBeenCalledWith(201)
    expect(state.inserted).toHaveLength(1)
  })

  it('uses the shared helper in all three places', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../modules/dropscan/routes/scan.routes.js', import.meta.url), 'utf8')
    expect(src.match(/insertTarimaWithCode\(/g)).toHaveLength(3)
    expect(src).not.toMatch(/e\.code === '23505' && attempt < 4/)
  })
})

describe('importer write', () => {
  it('survives a code collision with an aborting transaction', async () => {
    const { writeTarima } = await import('../modules/dropscan/utils/dropscanImportWrite.js')
    const { client, state } = makeAbortingClient({
      collisions: 1,
      handlers: [(text) => (text.includes('guide_limit') ? { rows: [{ guide_limit: null }] } : null)],
    })
    const result = await writeTarima(client, {
      tenantId: 't1', batchId: 'b1', reference: 'R1', checkCodes: [],
      record: { empresaId: 1, canalId: 2, operatorId: 3, operatorName: 'Ana' },
      guias: [{ code: 'G1', peso: null, scannedAt: '2026-12-01T10:00:00Z' }],
    })
    expect(result.tarimaCode).toMatch(/^TAR-/)
    expect(state.inserted).toHaveLength(1)
  })
})
