import { expect, it, vi } from 'vitest'
import { makeRes, TENANT } from './helpers/inventoryImportFakes.js'

vi.mock('../config/database.js', () => ({
  isDatabaseUnavailableError: (err) => err.code === 'ECONNRESET',
}))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: vi.fn(), loadFullUser: vi.fn(), auditLog: vi.fn(),
}))
vi.mock('../shared/middleware/permissions.js', () => ({ requirePermission: () => vi.fn() }))

function request(tTransaction) {
  const rows = [1, 2].map((n) => ({
    row: n, referencia: `R${n}`, codigo_caja: `BOX${n}`, fecha_hora: '2026-01-01 10:00',
    operador: 'a@example.com', ubicacion: 'A-1',
  }))
  return {
    tenantId: TENANT, user: { id: 1 }, body: { rows }, headers: {}, tTransaction,
    tQuery: async (sql) => ({ rows: sql.includes('FROM usuarios') ? [{ email: 'a@example.com', id: 1 }] : [] }),
  }
}

it('omite los grupos si la espera del bloqueo del tenant agota los 90 s', async () => {
  const { createCommitHandler } = await import('../modules/recepcion/routes/recepcionImport.routes.js')
  let time = 0
  const query = vi.fn(async (sql) => {
    if (sql.includes('pg_advisory_xact_lock')) time = 90_000
    return { rows: [{ id: 'batch' }] }
  })
  const tTransaction = vi.fn((run) => run({ query }))
  const res = makeRes()
  await createCommitHandler({ clock: () => time })(request(tTransaction), res)
  expect(res.body.data.created).toEqual([])
  expect(res.body.data.rejected.map(({ errors }) => errors[0].code)).toEqual(['NOT_PROCESSED', 'NOT_PROCESSED'])
  expect(tTransaction).toHaveBeenCalledTimes(2)
  expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO inbound_orders'))).toBe(false)
})

it('omite los grupos restantes si la base deja de estar disponible', async () => {
  const { commitRecepcionImport } = await import('../modules/recepcion/routes/recepcionImport.routes.js')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const tTransaction = vi.fn()
    .mockImplementationOnce((run) => run({ query: async () => ({ rows: [{ id: 'batch' }] }) }))
    .mockRejectedValueOnce(Object.assign(new Error('detalle privado'), { code: 'ECONNRESET' }))
  const res = makeRes()
  try {
    await commitRecepcionImport(request(tTransaction), res)
    expect(res.body.data.rejected.map(({ errors }) => errors[0].code)).toEqual(['IMPORT_FAILED', 'NOT_PROCESSED'])
    expect(tTransaction).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(res.body)).not.toContain('detalle privado')
  } finally {
    log.mockRestore()
  }
})
