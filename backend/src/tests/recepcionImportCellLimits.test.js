import { expect, it, vi } from 'vitest'
import { makeRes } from './helpers/inventoryImportFakes.js'

vi.mock('../config/database.js', () => ({ isDatabaseUnavailableError: () => false }))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: vi.fn(), loadFullUser: vi.fn(), auditLog: vi.fn(),
}))
vi.mock('../shared/middleware/permissions.js', () => ({ requirePermission: () => vi.fn() }))

it.each(['referencia', 'orden_existente', 'codigo_caja', 'fecha_hora', 'operador', 'ubicacion', 'cliente'])(
  'rechaza una celda excesiva de %s en ambas rutas antes de consultar la base',
  async (field) => {
    const { previewRecepcionImport, commitRecepcionImport } = await import('../modules/recepcion/routes/recepcionImport.routes.js')
    for (const handler of [previewRecepcionImport, commitRecepcionImport]) {
      const res = makeRes()
      const tQuery = vi.fn()
      const tTransaction = vi.fn()
      await handler({ body: { rows: [{ row: 2, [field]: 'x'.repeat(256) }] }, tQuery, tTransaction }, res)
      expect(res.statusCode).toBe(400)
      expect(res.body.code).toBe('INVALID_ROWS')
      expect(tQuery).not.toHaveBeenCalled()
      expect(tTransaction).not.toHaveBeenCalled()
    }
  },
)
