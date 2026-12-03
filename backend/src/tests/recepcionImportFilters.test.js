import { expect, it, vi } from 'vitest'
import { makeRes, TENANT } from './helpers/inventoryImportFakes.js'
import router from '../modules/recepcion/routes/recepcion.routes.js'

vi.mock('../config/database.js', () => ({ isDatabaseUnavailableError: () => false }))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: vi.fn(), loadFullUser: vi.fn(), auditLog: vi.fn(),
}))
vi.mock('../shared/middleware/permissions.js', () => ({
  requirePermission: () => vi.fn(), requireAnyPermission: () => vi.fn(),
}))
vi.mock('../modules/middleware/usageGuard.js', () => ({ checkModuleLimit: vi.fn() }))

const listOrders = router.stack.find(({ route }) => route?.path === '/orders' && route.methods.get)
  .route.stack.at(-1).handle

it('filtra importados y busca por referencia importada en el conteo y la pagina', async () => {
  const order = { id: 'order', import_batch_id: 'batch', import_reference: 'entrada' }
  const tQuery = vi.fn()
    .mockResolvedValueOnce({ rows: [{ count: '1' }] })
    .mockResolvedValueOnce({ rows: [order] })
  const res = makeRes()
  await listOrders({ tenantId: TENANT, query: { q: 'entrada', imported: '1', estado: 'completo', page: '2', limit: '10' }, tQuery }, res)
  expect(res.body).toEqual({ orders: [order], total: 1, page: 2, limit: 10 })
  const [[countSql], [listSql, params]] = tQuery.mock.calls
  for (const sql of [countSql, listSql]) {
    expect(sql).toContain('o.import_batch_id IS NOT NULL')
    expect(sql).toContain('o.import_reference ILIKE $3')
    expect(sql).toContain('o.reference_no ILIKE $3')
    expect(sql).toContain('o.estado = $2')
  }
  expect(params).toEqual([TENANT, 'completo', '%entrada%', 10, 10])
})

it('conserva el listado sin filtro de importados por defecto', async () => {
  const tQuery = vi.fn().mockResolvedValueOnce({ rows: [{ count: '0' }] }).mockResolvedValueOnce({ rows: [] })
  await listOrders({ tenantId: TENANT, query: {}, tQuery }, makeRes())
  expect(tQuery.mock.calls.every(([sql]) => !sql.includes('o.import_batch_id IS NOT NULL'))).toBe(true)
})
