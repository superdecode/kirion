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

const { SURTIDO_CELL_LIMITS } = await import('../modules/wms/routes/surtidoImport.routes.js')
const { SURTIDO_ORDER_LIMITS } = await import('../modules/wms/utils/surtidoImportOrders.js')

// Mismo literal que debe copiar el frontend (modulo Surtido, import): cambiar uno obliga a cambiar ambos.
const EXPECTED = {
  referencia: 255, orden_salida: 255, codigo_caja: 255, fecha_hora: 255, operador: 255,
  cantidad: 255, ubicacion: 255, tarima_ref: 255, notas: 1000,
}
const EXPECTED_ORDERS = {
  outbound_order_no: 255, text: 500, boxesPerOrder: 5000, codesPerBox: 20, codeLength: 100, maxOrders: 5000, requestBytes: 4194304,
}

describe('Surtido caps', () => {
  it('SURTIDO_CELL_LIMITS equals the documented table', () => {
    expect(SURTIDO_CELL_LIMITS).toEqual(EXPECTED)
  })

  it('SURTIDO_ORDER_LIMITS equals the documented table for the orders block', () => {
    expect(SURTIDO_ORDER_LIMITS).toEqual(EXPECTED_ORDERS)
  })
})
