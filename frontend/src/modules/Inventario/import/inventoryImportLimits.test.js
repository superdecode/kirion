import { readFileSync } from 'node:fs'
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('../../WmsHub/services/googleSheetsService', () => ({ getInventoryList: vi.fn() }))

import { INVENTORY_CELL_LIMITS } from './inventoryImportLimits'
import { inventoryImportDefinition } from './inventoryImportDefinition'

const BACKEND = new URL('../../../../../backend/src/modules/wms/routes/inventoryImport.routes.js', import.meta.url)

// Lee la tabla del servidor como texto: TEXT_CELL, la lista de claves y el tope de notas.
function serverLimits() {
  const text = readFileSync(BACKEND, 'utf8')
  const textCell = Number(/const TEXT_CELL = (\d+)/.exec(text)[1])
  const keys = /\.\.\.\[([^\]]+)\]/.exec(text)[1].match(/'(\w+)'/g).map((k) => k.slice(1, -1))
  const notas = Number(/\['notas', (\d+)\]/.exec(text)[1])
  return { ...Object.fromEntries(keys.map((key) => [key, textCell])), notas }
}

describe('inventory import cell limits', () => {
  it('match the server table exactly', () => {
    expect({ ...INVENTORY_CELL_LIMITS }).toEqual(serverLimits())
  })

  it('equal the literal table the backend test snapshots', () => {
    expect({ ...INVENTORY_CELL_LIMITS }).toEqual({
      codigo: 255, codigo_2: 255, referencia: 255, ubicacion_origen: 255, ubicacion_destino: 255,
      operador: 255, tipo: 255, estado: 255, fecha_hora: 255, notas: 1000,
    })
  })

  it('are applied to the definition columns', () => {
    const byKey = Object.fromEntries(inventoryImportDefinition.columns.map((c) => [c.key, c.maxLength]))
    expect(byKey.notas).toBe(1000)
    expect(byKey.codigo).toBe(255)
  })
})
