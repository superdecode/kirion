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

const { DESPACHO_CELL_LIMITS } = await import('../modules/despacho/routes/despachoImport.routes.js')

// Mismo literal que la prueba del frontend (modulo Despacho, import): cambiar uno obliga a cambiar ambos.
const EXPECTED = {
  referencia: 255, tipo: 255, conductor: 255, unidad: 255, fecha_salida: 255, destino: 255,
  orden_salida: 255, codigo_caja: 255, fecha_hora: 255, operador: 255, tarima_ref: 255,
}

describe('DESPACHO_CELL_LIMITS', () => {
  it('equals the documented table mirrored by the frontend', () => {
    expect(DESPACHO_CELL_LIMITS).toEqual(EXPECTED)
  })
})
