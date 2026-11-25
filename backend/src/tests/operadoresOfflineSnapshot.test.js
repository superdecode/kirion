import { describe, it, expect, vi } from 'vitest'

vi.mock('../config/database.js', () => ({ query: vi.fn(), getClient: vi.fn() }))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, res, next) => next(),
  loadFullUser: (req, res, next) => next(),
  auditLog: () => (req, res, next) => next()
}))
vi.mock('../shared/middleware/permissions.js', () => ({
  requirePermission: (modulo, accion) => {
    const mw = (req, res, next) => next()
    mw.permiso = `${modulo}.${accion}`
    return mw
  }
}))

const { default: router } = await import('../modules/dropscan/routes/operadores.routes.js')

const layers = router.stack.filter(l => l.route)
const findRoute = (method, path) => layers.find(l => l.route.path === path && l.route.methods[method])

const makeRes = () => {
  const res = { statusCode: 200, body: null }
  res.status = (c) => ({ ...res, json: (b) => { res.statusCode = c; res.body = b } })
  res.json = (b) => { res.body = b }
  return res
}

describe('GET /offline-snapshot', () => {
  it('is registered before any /:id route and requires dropscan.escaneo ver', () => {
    const paths = layers.map(l => l.route.path)
    const snap = paths.indexOf('/offline-snapshot')
    const firstId = paths.findIndex(p => p.startsWith('/:id'))
    expect(snap).toBeGreaterThan(-1)
    expect(snap).toBeLessThan(firstId)
    const stack = findRoute('get', '/offline-snapshot').route.stack
    expect(stack.some(s => s.handle.permiso === 'dropscan.escaneo.ver')).toBe(true)
  })

  it('queries only active, non-deleted operators of the tenant and returns the shape', async () => {
    const rows = [{ id: 1, nombre: 'Ana', pin_hash: 'h1' }]
    const tQuery = vi.fn().mockResolvedValue({ rows })
    const handler = findRoute('get', '/offline-snapshot').route.stack.at(-1).handle
    const res = makeRes()
    await handler({ tQuery, tenantId: 'tenant-1' }, res)
    const [sql, params] = tQuery.mock.calls[0]
    expect(sql).toMatch(/activo = true/)
    expect(sql).toMatch(/eliminado = false/)
    expect(sql).toMatch(/tenant_id = \$1/)
    expect(params).toEqual(['tenant-1'])
    expect(res.body.operadores).toEqual(rows)
    expect(Number.isNaN(Date.parse(res.body.generated_at))).toBe(false)
  })

  it('returns 500 without leaking details on query failure', async () => {
    const tQuery = vi.fn().mockRejectedValue(new Error('db down'))
    const handler = findRoute('get', '/offline-snapshot').route.stack.at(-1).handle
    const res = makeRes()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handler({ tQuery, tenantId: 't' }, res)
    spy.mockRestore()
    expect(res.statusCode).toBe(500)
    expect(JSON.stringify(res.body)).not.toMatch(/db down/)
  })
})
