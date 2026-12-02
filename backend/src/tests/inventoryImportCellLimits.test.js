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

const { INVENTORY_CELL_LIMITS } = await import('../modules/wms/routes/inventoryImport.routes.js')

// Mismo literal que frontend/src/modules/Inventario/import/inventoryImportLimits.test.js
// compara contra el archivo de rutas: si cambia uno, cambian ambos lados.
const EXPECTED = {
  codigo: 255, codigo_2: 255, referencia: 255, ubicacion_origen: 255, ubicacion_destino: 255,
  operador: 255, tipo: 255, estado: 255, fecha_hora: 255, notas: 1000,
}

describe('INVENTORY_CELL_LIMITS', () => {
  it('equals the documented table mirrored by the frontend', () => {
    expect(INVENTORY_CELL_LIMITS).toEqual(EXPECTED)
  })
})
