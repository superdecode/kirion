import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { DROPSCAN_CELL_LIMITS } from './dropscanImportLimits'

const BACKEND = new URL('../../../../../backend/src/modules/dropscan/routes/dropscanImport.routes.js', import.meta.url)

// Reads the server table as text: TEXT_CELL and the list of keys it applies to.
function serverLimits() {
  const text = readFileSync(BACKEND, 'utf8')
  const textCell = Number(/const TEXT_CELL = (\d+)/.exec(text)[1])
  const keys = /export const DROPSCAN_CELL_LIMITS[\s\S]*?\[([^\]]+)\]\.map/.exec(text)[1]
    .match(/'(\w+)'/g).map((k) => k.slice(1, -1))
  return Object.fromEntries(keys.map((key) => [key, textCell]))
}

describe('dropscan import cell limits', () => {
  it('match the server table exactly', () => {
    expect({ ...DROPSCAN_CELL_LIMITS }).toEqual(serverLimits())
  })

  it('equal the literal table of the contract', () => {
    expect({ ...DROPSCAN_CELL_LIMITS }).toEqual({
      referencia: 255, empresa: 255, canal: 255, fecha_hora: 255, operador: 255, codigo_guia: 255, peso_kg: 255,
    })
  })

  it('is frozen', () => {
    expect(Object.isFrozen(DROPSCAN_CELL_LIMITS)).toBe(true)
  })
})
