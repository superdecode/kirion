import { readFileSync } from 'node:fs'
import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('../config/database.js', () => ({
  query: vi.fn(() => { throw new Error('sin base en pruebas') }),
  isDatabaseUnavailableError: () => false,
}))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, res, next) => next(),
  loadFullUser: (req, res, next) => next(),
  auditLog: vi.fn(),
}))
vi.mock('../shared/middleware/permissions.js', () => ({
  requirePermission: vi.fn(() => (req, res, next) => next()),
  requireAnyPermission: vi.fn(() => (req, res, next) => next()),
}))
vi.mock('../modules/middleware/usageGuard.js', () => ({ checkModuleLimit: vi.fn() }))

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const server = read('../server.js')
const folios = read('../modules/despacho/routes/folios.routes.js')

const { default: router } = await import('../modules/despacho/routes/folios.routes.js')
const { importFolioFilterClauses } = await import('../modules/despacho/utils/folioImportFilters.js')

const listHandler = router.stack.find((l) => l.route?.path === '/' && l.route.methods.get).route.stack.at(-1).handle

async function list(query) {
  const calls = []
  const req = {
    tenantId: 't1', query, fullUser: { zona_horaria: 'America/Mexico_City' },
    tQuery: vi.fn(async (sql, params) => { calls.push({ sql, params }); return { rows: [{ id: 'f1', import_batch_id: 'b1', import_reference: 'R' }] } }),
  }
  const res = { body: null, json(b) { this.body = b; return this } }
  await listHandler(req, res)
  return { calls, res }
}

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))

describe('importFolioFilterClauses', () => {
  it('adds nothing without filters', () => {
    expect(importFolioFilterClauses({}, 4)).toEqual({ clauses: [], params: [] })
    expect(importFolioFilterClauses({ imported: '0', referencia: '  ' }, 4)).toEqual({ clauses: [], params: [] })
  })

  it('filters imported folios with imported=1', () => {
    expect(importFolioFilterClauses({ imported: '1' }, 4)).toEqual({ clauses: ['f.import_batch_id IS NOT NULL'], params: [] })
  })

  it('searches the import reference with the next parameter number and caps the term', () => {
    const { clauses, params } = importFolioFilterClauses({ referencia: ` ${'x'.repeat(300)} ` }, 4)
    expect(clauses).toHaveLength(1)
    expect(clauses[0]).toContain("COALESCE(f.import_reference, '') ILIKE $4 OR f.folio_numero ILIKE $4")
    expect(params[0]).toBe(`%${'x'.repeat(255)}%`)
  })
})

describe('GET /api/despacho/folios', () => {
  it('returns every folio column (including import_batch_id and import_reference) and keeps the plain query as before', async () => {
    const { calls, res } = await list({})
    expect(res.body.folios[0]).toMatchObject({ import_batch_id: 'b1', import_reference: 'R' })
    expect(calls[0].sql).toContain('SELECT f.*')
    expect(calls[0].sql).toContain("f.created_at >= now() - interval '30 days'")
    expect(calls[0].sql).not.toContain('import_reference')
    expect(calls[0].params).toEqual(['t1'])
  })

  it('imported=1 filters by batch and lifts the 30 day window (imported folios age out otherwise)', async () => {
    const { calls } = await list({ imported: '1' })
    expect(calls[0].sql).toContain('f.import_batch_id IS NOT NULL')
    expect(calls[0].sql).not.toContain("interval '30 days'")
    expect(calls[0].sql).toContain('LIMIT 500')
  })

  it('referencia searches import_reference with a bound parameter after the date filters', async () => {
    const { calls } = await list({ referencia: 'Lote', fecha_inicio: '2026-12-01', q: 'abc' })
    expect(calls[0].params).toEqual(['t1', '2026-12-01', '%abc%', '%Lote%', '%LOTE%'])
    expect(calls[0].sql).toContain("COALESCE(f.import_reference, '') ILIKE $4 OR f.folio_numero ILIKE $4")
  })
})

describe('GET /api/despacho/folios open folios and imported closed ones (B1)', () => {
  it('orders open folios first so a big import cannot push them past the 500 cap', async () => {
    const { calls } = await list({})
    expect(calls[0].sql).toContain("ORDER BY (f.estado IN ('borrador','en_proceso')) DESC, f.created_at DESC")
    expect(calls[0].sql).toContain('LIMIT 500')
  })

  it('leaves imported closed folios out of the unfiltered default window', async () => {
    const { calls } = await list({})
    expect(calls[0].sql).toContain("(f.import_batch_id IS NULL OR f.estado IN ('borrador','en_proceso'))")
  })

  it.each([
    ['imported=1', { imported: '1' }],
    ['referencia', { referencia: 'Lote' }],
    ['date range', { fecha_inicio: '2026-12-01' }],
    ['search text', { q: 'abc' }],
  ])('does not hide imported folios when %s is used', async (_name, query) => {
    const { calls } = await list(query)
    expect(calls[0].sql).not.toContain('f.import_batch_id IS NULL OR')
  })

  // Row-level model of the WHERE and ORDER BY of the default window (the SQL text is asserted above).
  it('600 imported closed folios plus 5 old open ones: the 5 open ones are returned', async () => {
    const { calls } = await list({})
    const sql = calls[0].sql
    expect(sql).toContain('f.import_batch_id IS NULL OR f.estado IN')
    const now = Date.parse('2026-12-02T00:00:00Z')
    const imported = Array.from({ length: 600 }, (_, i) => ({ id: `i${i}`, estado: 'cerrado', imp: true, at: now - i }))
    const open = Array.from({ length: 5 }, (_, i) => ({ id: `o${i}`, estado: i % 2 ? 'borrador' : 'en_proceso', imp: false, at: now - 20 * 86400000 - i }))
    const isOpen = (f) => ['borrador', 'en_proceso'].includes(f.estado)
    const inWindow = (f) => (f.at >= now - 30 * 86400000 || isOpen(f)) && (!f.imp || isOpen(f))
    const rows = [...imported, ...open].filter(inWindow)
      .sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.at - a.at).slice(0, 500)
    expect(rows.map((f) => f.id)).toEqual(['o0', 'o1', 'o2', 'o3', 'o4'])
  })
})

describe('shared helpers keep the capture unchanged', () => {
  it('folios.routes uses the extracted helpers instead of its own copies', () => {
    expect(folios).toContain("from '../utils/folioNumero.js'")
    expect(folios).toContain("from '../utils/folioOrders.js'")
    expect(folios).not.toMatch(/async function findOrderConflicts/)
    expect(folios).not.toContain('Intl.DateTimeFormat')
  })
})

describe('server mounting', () => {
  it('mounts the import router before the folios router so :id routes cannot catch it', () => {
    const importLine = server.indexOf("app.use('/api/despacho/folios/import'")
    const foliosLine = server.indexOf("app.use('/api/despacho/folios',")
    expect(importLine).toBeGreaterThan(-1)
    expect(importLine).toBeLessThan(foliosLine)
    expect(server).toMatch(/\/api\/despacho\/folios\/import', tenantContext, tenantDB, moduleGuard\('despacho'\), despachoImportRoutes/)
  })
})

it('searches by order and compact box code before limiting imported results', () => {
  const { clauses, params } = importFolioFilterClauses({ imported: 1, referencia: '12345678/1' }, 2)
  expect(clauses[1]).toContain('fo_search.tenant_id = f.tenant_id')
  expect(clauses[1]).toContain('sc_search.tenant_id = f.tenant_id')
  expect(clauses[1]).toContain("REGEXP_REPLACE(UPPER(sc_search.codigo_caja), '[^A-Z0-9]', '', 'g') LIKE $3")
  expect(params).toEqual(['%12345678/1%', '%123456781%'])
})

it('gives an older cancellation priority over a newer conflicting folio for the same order', async () => {
  const { findOrderConflicts } = await import('../modules/despacho/utils/folioOrders.js')
  const run = vi.fn(async () => ({ rows: [] }))
  await findOrderConflicts(run, 't1', ['ORD123'])
  expect(run.mock.calls[0][0]).toMatch(/ORDER BY fo.outbound_order_no, \(fo.estado = 'devolucion'\) DESC, fo.created_at DESC/)
  expect(run.mock.calls[0][0]).toContain('f.tenant_id = fo.tenant_id')
})

describe('GET /api/despacho/folios/:id surtido totals', () => {
  const detailHandler = router.stack.find((l) => l.route?.path === '/:id' && l.route.methods.get).route.stack.at(-1).handle

  async function detailQueries() {
    const queries = []
    const client = { query: vi.fn(async (sql, params) => { queries.push({ sql, params }); return { rows: [] } }) }
    const req = { tenantId: 't1', params: { id: 'f1' }, tTransaction: async (fn) => fn(client) }
    const res = { status() { return this }, json() { return this } }
    await detailHandler(req, res)
    return queries
  }

  it('aggregates pick_sessions only for this tenant and the orders of the folio, not the whole table', async () => {
    const orders = (await detailQueries()).find((q) => q.sql.includes('FROM pick_sessions'))
    expect(orders.params).toEqual(['f1', 't1'])
    expect(orders.sql).toMatch(/FROM pick_sessions\s+WHERE tenant_id = \$2/)
    expect(orders.sql).toContain('outbound_order_no IN (SELECT outbound_order_no FROM dispatch_folio_orders WHERE folio_id = $1 AND tenant_id = $2)')
  })
})
