import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.hoisted(() => {
  const mem = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)) },
      removeItem: (k) => { mem.delete(k) },
    },
  })
})

vi.mock('../services/api.js', () => ({
  default: { get: vi.fn(), post: vi.fn(), defaults: { headers: { common: {} } } },
  setBackendStatusCallback: vi.fn(),
  setUnauthorizedCallback: vi.fn(),
  setGetTokenCallback: vi.fn(),
}))

import { useAuthStore } from './authStore'

const withPermisos = (permisos) =>
  useAuthStore.setState({ user: { id: 1, es_admin_tenant: false, permisos }, token: 't', isAuthenticated: true })

describe('legacy permission fallback (same rule as the backend)', () => {
  beforeEach(() => withPermisos({}))

  it('uses the legacy path only when the primary path is absent', () => {
    withPermisos({ inventory: { tarimas: 'eliminar' } })
    expect(useAuthStore.getState().hasPermission('inventario.registros', 'eliminar')).toBe(true)
  })

  it('an explicit sin_acceso on the primary path is not overridden by the legacy path', () => {
    withPermisos({ inventario: { registros: 'sin_acceso' }, inventory: { tarimas: 'eliminar' } })
    expect(useAuthStore.getState().hasPermission('inventario.registros', 'eliminar')).toBe(false)
    expect(useAuthStore.getState().hasPermission('inventario.registros', 'ver')).toBe(false)
  })

  it('an explicit level on the primary path wins over a higher legacy level', () => {
    withPermisos({ inventario: { registros: 'ver' }, inventory: { tarimas: 'eliminar' } })
    expect(useAuthStore.getState().hasPermission('inventario.registros', 'eliminar')).toBe(false)
    expect(useAuthStore.getState().hasPermission('inventario.registros', 'ver')).toBe(true)
  })
})

describe('Productividad de Surtido permissions', () => {
  it('inherits the Surtido Registros level: edit there allows capturing here', () => {
    withPermisos({ surtido: { registros: 'actualizar' } })
    const s = useAuthStore.getState()
    expect(s.canView('surtido.productividad')).toBe(true)
    expect(s.hasPermission('surtido.productividad', 'actualizar')).toBe(true)
    withPermisos({ surtido: { registros: 'ver' } })
    expect(useAuthStore.getState().hasPermission('surtido.productividad', 'actualizar')).toBe(false)
  })
  it('an explicit level on the role wins over the inherited one', () => {
    withPermisos({ surtido: { registros: 'sin_acceso', productividad: 'actualizar' } })
    const s = useAuthStore.getState()
    expect(s.canView('surtido.productividad')).toBe(true)
    expect(s.hasPermission('surtido.productividad', 'actualizar')).toBe(true)
    withPermisos({ surtido: { registros: 'actualizar', productividad: 'sin_acceso' } })
    expect(useAuthStore.getState().canView('surtido.productividad')).toBe(false)
  })
  it('a role without Registros and without its own level does not see it', () => {
    withPermisos({ surtido: { validacion: 'crear' } })
    expect(useAuthStore.getState().canView('surtido.productividad')).toBe(false)
  })
})
