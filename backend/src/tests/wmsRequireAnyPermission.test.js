import { describe, it, expect, vi } from 'vitest'
import { requireAnyPermission } from '../modules/wms/routes/wms.routes.js'
import { getPermissionLevel } from '../shared/middleware/permissions.js'

const run = (user, requirements) => {
  const res = { status: vi.fn(() => res), json: vi.fn() }
  const next = vi.fn()
  requireAnyPermission(requirements)({ fullUser: user }, res, next)
  return { res, next }
}
const need = [{ modulePath: 'inventario.registros', action: 'ver' }]

describe('wms requireAnyPermission', () => {
  it('lets the tenant admin flag through', () => {
    expect(run({ es_admin_tenant: true, rol_nombre: 'Otro', permisos: {} }, need).next).toHaveBeenCalled()
  })

  it('keeps the legacy Administrador role name bypass', () => {
    expect(run({ es_admin_tenant: false, rol_nombre: 'Administrador', permisos: {} }, need).next).toHaveBeenCalled()
  })

  it('rejects an unauthenticated request with 401', () => {
    const { res, next } = run(undefined, need)
    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('checks permissions for other users and rejects with 403 when none match', () => {
    const allowed = { es_admin_tenant: false, rol_nombre: 'X', permisos: { inventario: { registros: 'ver' } } }
    expect(run(allowed, need).next).toHaveBeenCalled()
    const denied = run({ es_admin_tenant: false, rol_nombre: 'X', permisos: {} }, need)
    expect(denied.res.status).toHaveBeenCalledWith(403)
  })
})

describe('inventario.registros fallback', () => {
  it('falls back to the legacy inventory.tarimas permission', () => {
    expect(getPermissionLevel({ inventory: { tarimas: 'crear' } }, 'inventario.registros')).toBe('crear')
    expect(getPermissionLevel({ inventario: { registros: 'ver' }, inventory: { tarimas: 'crear' } }, 'inventario.registros')).toBe('ver')
  })
})

describe('ubicacionesCap', () => {
  it('lifts the cap only for snapshot=1', async () => {
    const { ubicacionesCap } = await import('../modules/wms/routes/wms.routes.js')
    expect(ubicacionesCap({ snapshot: '1' })).toBe(20000)
    expect(ubicacionesCap({ snapshot: 'false' })).toBe(20)
    expect(ubicacionesCap({ snapshot: '0', limit: '5' })).toBe(5)
    expect(ubicacionesCap({ snapshot: '1', full: '1' })).toBe(300)
  })
})

describe('findExistingCodes sql', () => {
  it('formats the day with to_char, not a DateStyle dependent cast', async () => {
    const { findExistingCodes } = await import('../modules/wms/utils/inventoryImportData.js')
    const runQuery = vi.fn().mockResolvedValue({ rows: [] })
    await findExistingCodes(runQuery, 't', { tz: 'America/Mexico_City', codes: ['A'], days: ['2026-12-01'] })
    const sql = runQuery.mock.calls[0][0]
    expect(sql).toContain("to_char((scanned_at AT TIME ZONE 'America/Mexico_City')::DATE, 'YYYY-MM-DD') AS day")
    expect(sql).not.toContain('::text AS day')
  })
})

describe('explicit sin_acceso is not overridden by the legacy fallback', () => {
  const legacy = { inventory: { tarimas: 'crear' } }

  it('keeps sin_acceso when inventario.registros is explicitly sin_acceso', () => {
    expect(getPermissionLevel({ inventario: { registros: 'sin_acceso' }, ...legacy }, 'inventario.registros')).toBe('sin_acceso')
  })

  it('still falls back when the primary path is absent', () => {
    expect(getPermissionLevel({ inventario: {}, ...legacy }, 'inventario.registros')).toBe('crear')
    expect(getPermissionLevel(legacy, 'inventario.registros')).toBe('crear')
  })

  it('wms requireAnyPermission rejects the user with explicit sin_acceso', () => {
    const user = { es_admin_tenant: false, rol_nombre: 'X', permisos: { inventario: { registros: 'sin_acceso' }, ...legacy } }
    const denied = run(user, need)
    expect(denied.res.status).toHaveBeenCalledWith(403)
    expect(denied.next).not.toHaveBeenCalled()
  })
})
