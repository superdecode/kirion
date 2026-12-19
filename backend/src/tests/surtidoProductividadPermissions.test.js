import { describe, it, expect } from 'vitest'
import { getPermissionLevel } from '../shared/middleware/permissions.js'

describe('surtido.productividad permission level', () => {
  it('inherits the surtido.registros level, so editing Registros allows capturing', () => {
    expect(getPermissionLevel({ surtido: { registros: 'actualizar' } }, 'surtido.productividad')).toBe('actualizar')
    expect(getPermissionLevel({ surtido: { registros: 'ver' } }, 'surtido.productividad')).toBe('ver')
  })
  it('an explicit level wins, including sin_acceso', () => {
    expect(getPermissionLevel({ surtido: { registros: 'sin_acceso', productividad: 'actualizar' } }, 'surtido.productividad')).toBe('actualizar')
    expect(getPermissionLevel({ surtido: { registros: 'actualizar', productividad: 'sin_acceso' } }, 'surtido.productividad')).toBe('sin_acceso')
  })
  it('has no access without Registros or its own level', () => {
    expect(getPermissionLevel({ surtido: { validacion: 'crear' } }, 'surtido.productividad')).toBe('sin_acceso')
  })
})
