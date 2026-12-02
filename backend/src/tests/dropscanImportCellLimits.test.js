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

const { DROPSCAN_CELL_LIMITS } = await import('../modules/dropscan/routes/dropscanImport.routes.js')

// Mismo literal que la prueba del frontend (modulo DropScan, import): cambiar uno obliga a cambiar ambos.
const EXPECTED = {
  referencia: 255, empresa: 255, canal: 255, fecha_hora: 255, operador: 255, codigo_guia: 255, peso_kg: 255,
}

describe('DROPSCAN_CELL_LIMITS', () => {
  it('equals the documented table mirrored by the frontend', () => {
    expect(DROPSCAN_CELL_LIMITS).toEqual(EXPECTED)
  })
})
