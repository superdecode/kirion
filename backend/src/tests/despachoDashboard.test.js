import { vi, describe, it, expect } from 'vitest'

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
}))

const { default: router } = await import('../modules/despacho/routes/dashboard.routes.js')
const handler = router.stack.find((l) => l.route?.path === '/' && l.route.methods.get).route.stack.at(-1).handle

async function load() {
  const sqls = []
  const client = { query: vi.fn(async (sql) => { sqls.push(sql); return { rows: [{}] } }) }
  const req = { tenantId: 't1', query: {}, fullUser: { zona_horaria: 'America/Mexico_City' }, tTransaction: async (fn) => fn(client) }
  const res = { body: null, json(b) { this.body = b; return this }, status() { return this } }
  await handler(req, res)
  return { sqls, res }
}

describe('despacho dashboard and imported folios (M1)', () => {
  it('the average time (fecha_salida - created_at) leaves imported folios out', async () => {
    const { sqls } = await load()
    const avg = sqls.filter((sql) => sql.includes('fecha_salida - created_at'))
    expect(avg).toHaveLength(1)
    expect(avg[0]).toContain('import_batch_id IS NULL')
  })

  it('the other queries still count imported folios on the import day', async () => {
    const { sqls } = await load()
    const others = sqls.filter((sql) => !sql.includes('fecha_salida - created_at'))
    expect(others.length).toBe(7)
    expect(others.some((sql) => sql.includes('import_batch_id'))).toBe(false)
  })
})
