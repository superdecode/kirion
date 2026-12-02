import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { DESPACHO_CELL_LIMITS } from './despachoImportLimits'

const BACKEND = new URL('../../../../../backend/src/modules/despacho/routes/despachoImport.routes.js', import.meta.url)

// Reads the server table as text: TEXT_CELL and the list of keys it applies to.
function serverLimits() {
  const text = readFileSync(BACKEND, 'utf8')
  const textCell = Number(/const TEXT_CELL = (\d+)/.exec(text)[1])
  const keys = /export const DESPACHO_CELL_LIMITS[\s\S]*?\[([^\]]+)\]\.map/.exec(text)[1]
    .match(/'(\w+)'/g).map((k) => k.slice(1, -1))
  return Object.fromEntries(keys.map((key) => [key, textCell]))
}

describe('despacho import cell limits', () => {
  it('match the server table exactly', () => {
    expect({ ...DESPACHO_CELL_LIMITS }).toEqual(serverLimits())
  })

  it('equal the literal table of the contract', () => {
    expect({ ...DESPACHO_CELL_LIMITS }).toEqual(Object.fromEntries([
      'referencia', 'tipo', 'conductor', 'unidad', 'fecha_salida', 'destino',
      'orden_salida', 'codigo_caja', 'fecha_hora', 'operador', 'tarima_ref',
    ].map((key) => [key, 255])))
  })

  it('is frozen', () => {
    expect(Object.isFrozen(DESPACHO_CELL_LIMITS)).toBe(true)
  })
})
