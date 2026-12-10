import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import express from 'express'

// Only the database and the auth/permission layers are replaced; the real routers
// (with every route declared before and after the new ones) are mounted exactly as
// server.js does, so a shadowing route or a wrong param name would show up here.
vi.mock('../config/database.js', () => ({
  isDatabaseUnavailableError: vi.fn(() => false),
  query: vi.fn(),
  tenantQuery: vi.fn(),
  getClient: vi.fn(),
}))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, _res, next) => { req.user = { id: 7, tenant_id: 't1' }; next() },
  loadFullUser: (_req, _res, next) => next(),
  auditLog: vi.fn(),
}))
vi.mock('../shared/middleware/permissions.js', () => ({
  requirePermission: () => (_req, _res, next) => next(),
  requireAnyPermission: () => (_req, _res, next) => next(),
  getPermissionLevel: () => 'total',
  resolvePermission: () => true,
}))

const { default: recepcionRoutes } = await import('../modules/recepcion/routes/recepcion.routes.js')
const { default: recepcionValidacionRoutes } = await import('../modules/recepcion/routes/validacion.routes.js')
const { default: foliosRoutes } = await import('../modules/despacho/routes/folios.routes.js')

const tQuery = vi.fn()
// A plain function can stand in for tQuery in a test (see the failure case below).
let tQueryOverride = null
let server
let base

beforeAll(async () => {
  const app = express()
  app.use((req, _res, next) => { req.tenantId = 't1'; req.tQuery = tQueryOverride || tQuery; next() })
  app.use('/api/recepcion', recepcionRoutes)
  app.use('/api/recepcion', recepcionValidacionRoutes)
  app.use('/api/despacho/folios', foliosRoutes)
  await new Promise((resolve) => { server = app.listen(0, resolve) })
  base = `http://127.0.0.1:${server.address().port}`
})
afterAll(() => new Promise((resolve) => server.close(resolve)))
beforeEach(() => { tQuery.mockReset(); tQueryOverride = null })

describe('GET /api/recepcion/orders/:id/validation-pulse', () => {
  it('reaches the pulse handler with tenant, order and viewer, and is never cached', async () => {
    tQuery.mockResolvedValue({ rows: [{ lines_n: 4, lines_digest: 'a:b:c', events_n: 2, events_digest: 'e' }] })
    const res = await fetch(`${base}/api/recepcion/orders/ord-1/validation-pulse`)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ lines: { n: 4, digest: 'a:b:c' }, events: { n: 2, digest: 'e' } })
    expect(tQuery).toHaveBeenCalledTimes(1)
    expect(tQuery.mock.calls[0][1]).toEqual(['t1', 'ord-1', 7])
  })

  it('answers 500 (not a fake "no changes") when the database fails', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // A plain function, not a throwing vi.fn: with Vitest 4 the vi.fn version failed this
    // test with 'db down' even though the route catches the error and answers 500.
    tQueryOverride = async () => { throw new Error('db down') }
    const res = await fetch(`${base}/api/recepcion/orders/ord-1/validation-pulse`)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Error consultando cambios de la orden' })
    consoleSpy.mockRestore()
  })
})

describe('GET /api/despacho/folios/:id/scans/pulse', () => {
  it('reaches the pulse handler, not the scans list or the folio detail', async () => {
    tQuery.mockResolvedValue({ rows: [{ n: 3, digest: '99' }] })
    const res = await fetch(`${base}/api/despacho/folios/fol-1/scans/pulse`)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ n: 3, digest: '99' })
    expect(tQuery.mock.calls[0][1]).toEqual(['t1', 'fol-1', 7])
    expect(tQuery.mock.calls[0][0]).toMatch(/hashtextextended/)
  })

  it('leaves the existing scans list route working', async () => {
    tQuery.mockResolvedValue({ rows: [{ id: 's1' }] })
    const res = await fetch(`${base}/api/despacho/folios/fol-1/scans`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ scans: [{ id: 's1' }] })
    expect(tQuery.mock.calls[0][0]).not.toMatch(/hashtextextended/)
  })
})

describe('GET /api/recepcion/orders/:id/scan-events cache bypass', () => {
  const eventsUrl = (extra = '') => `${base}/api/recepcion/orders/ord-cache/scan-events?resultados=correcto&compact=1&limit=10${extra}`
  const eventQueries = () => tQuery.mock.calls.filter(([sql]) => /FROM inbound_scan_events e/.test(sql)).length

  it('serves the 12 s cached copy normally but skips it with fresh=1', async () => {
    tQuery.mockImplementation(async (sql) => (/count/i.test(sql) ? { rows: [{ total: 1 }] } : { rows: [{ id: 'e1' }] }))

    await fetch(eventsUrl())
    await fetch(eventsUrl())
    expect(eventQueries()).toBe(1)

    await fetch(eventsUrl('&fresh=1'))
    expect(eventQueries()).toBe(2)
  })
})
