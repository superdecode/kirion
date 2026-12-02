import { vi, describe, it, expect } from 'vitest'

vi.mock('../config/database.js', () => ({
  query: vi.fn(() => { throw new Error('sin base en pruebas') }),
  UUID_RE: /./,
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

const { default: router } = await import('../modules/dropscan/routes/tarimas.routes.js')
const layer = router.stack.find((l) => l.route?.path === '/:tarimaId/guias' && l.route.methods.post)
const handler = layer.route.stack[layer.route.stack.length - 1].handle

function run(codigo, { existing = [] } = {}) {
  const calls = []
  const req = {
    tenantId: 't1', params: { tarimaId: '4' }, body: { codigo_guia: codigo }, fullUser: { id: 3 },
    tQuery: vi.fn(async (sql, params) => {
      calls.push({ sql, params })
      if (sql.includes('FROM tarimas WHERE id')) return { rows: [{ id: 4, cantidad_guias: 1, folio_asignado: null }] }
      if (sql.includes('SELECT id FROM guias WHERE tarima_id')) return { rows: existing.includes(params[1]) ? [{ id: 1 }] : [] }
      if (sql.includes('MAX(CAST(posicion')) return { rows: [{ max_pos: 1 }] }
      if (sql.includes('INSERT INTO guias')) return { rows: [{ id: 9, codigo_guia: params[1], posicion: 2 }] }
      return { rows: [] }
    }),
  }
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
  return handler(req, res).then(() => ({ res, calls }))
}

describe('POST /:tarimaId/guias normalization', () => {
  it('stores the trimmed upper-case code', async () => {
    const { calls } = await run('  abc123 ')
    expect(calls.find((c) => c.sql.includes('INSERT INTO guias')).params[1]).toBe('ABC123')
  })

  it('detects a duplicate typed in lowercase', async () => {
    const { res, calls } = await run('abc123', { existing: ['ABC123'] })
    expect(res.status).toHaveBeenCalledWith(400)
    expect(calls.some((c) => c.sql.includes('INSERT INTO guias'))).toBe(false)
  })

  it('rejects a blank code', async () => {
    const { res } = await run('   ')
    expect(res.status).toHaveBeenCalledWith(400)
  })
})
