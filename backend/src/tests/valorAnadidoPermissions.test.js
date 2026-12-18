import { vi, describe, it, expect } from 'vitest'

vi.mock('../config/database.js', () => ({
  UUID_RE: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  isDatabaseUnavailableError: () => false,
}))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, res, next) => next(),
  loadFullUser: (req, res, next) => next(),
  auditLog: vi.fn().mockResolvedValue(undefined),
}))

const { default: router } = await import('../modules/wms/routes/valorAnadido.routes.js')

// La compuerta de permisos es el tercer middleware de cada ruta (tras autenticacion y usuario).
const routes = router.stack.filter((l) => l.route).map((l) => ({
  method: Object.keys(l.route.methods)[0].toUpperCase(),
  path: l.route.path,
  gate: l.route.stack[2].handle,
}))

async function run(gate, user) {
  let status = null
  let passed = false
  const res = { status(code) { status = code; return this }, json() { return this } }
  await gate({ fullUser: user, tenantId: 't1', originalUrl: '/x' }, res, () => { passed = true })
  return passed ? 200 : status
}

const user = (permisos) => ({ id: 1, es_admin_tenant: false, permisos })
const ROUTES_BY_PERMISSION = {
  'POST /assign': 'asignar', 'POST /unassign': 'asignar', 'POST /members': 'asignar',
  'POST /complete': 'completar', 'POST /reopen': 'reabrir', 'GET /export': 'exportar',
  'POST /teams': 'equipos', 'PUT /teams/:id': 'equipos', 'DELETE /teams/:id': 'equipos',
  'GET /productivity': 'productividad', 'GET /productivity/summary': 'productividad', 'GET /productivity/person/:id': 'productividad',
  'PUT /orders/:obc/config': 'asignar', 'POST /orders/:obc/notes': 'completar', 'POST /orders/:obc/anomaly': 'completar', 'POST /orders/:obc/anomaly/resolve': 'completar', 'GET /operators': 'ordenes', 'POST /operators': 'equipos', 'PUT /operators/:id': 'equipos', 'DELETE /operators/:id': 'equipos', 'GET /overview': 'ordenes', 'GET /teams': 'ordenes', 'GET /orders/:obc/events': 'ordenes',
}
const find = (key) => routes.find((r) => `${r.method} ${r.path}` === key).gate

describe('Valor Anadido permissions are enforced by the backend', () => {
  it('covers every route', () => {
    const covered = Object.keys(ROUTES_BY_PERMISSION).length + 1 // + GET /status (varios modulos)
    expect(routes).toHaveLength(covered)
  })

  it('a user with no access to Surtido cannot call any action', async () => {
    for (const key of Object.keys(ROUTES_BY_PERMISSION)) {
      expect(await run(find(key), user({}))).toBe(403)
    }
    expect(await run(find('GET /status'), user({}))).toBe(403)
  })

  it('a role that only views Surtido orders can read but not assign, complete, reopen, export or manage teams', async () => {
    const viewer = user({ surtido: { ordenes: 'ver' } })
    for (const [key, perm] of Object.entries(ROUTES_BY_PERMISSION)) {
      const expected = ['ordenes', 'productividad'].includes(perm) ? 200 : 403
      expect(await run(find(key), viewer), key).toBe(expected)
    }
  })

  it('a role with actualizar in Surtido orders inherits the new permissions by default', async () => {
    const operator = user({ surtido: { ordenes: 'actualizar' } })
    for (const key of Object.keys(ROUTES_BY_PERMISSION)) {
      // Dar de baja un operador exige "eliminar", igual que con los surtidores.
      expect(await run(find(key), operator), key).toBe(key === 'DELETE /operators/:id' ? 403 : 200)
    }
    expect(await run(find('DELETE /operators/:id'), user({ surtido: { ordenes: 'eliminar' } }))).toBe(200)
  })

  it('each level opens only its own actions', async () => {
    const creator = user({ valor_anadido: { asignar: 'crear', completar: 'crear', equipos: 'crear' } })
    for (const key of ['POST /assign', 'POST /complete', 'POST /orders/:obc/anomaly', 'POST /operators', 'POST /teams']) {
      expect(await run(find(key), creator), key).toBe(200)
    }
    for (const key of ['POST /unassign', 'PUT /orders/:obc/config', 'POST /orders/:obc/anomaly/resolve', 'PUT /operators/:id', 'DELETE /operators/:id']) {
      expect(await run(find(key), creator), key).toBe(403)
    }
  })

  it('inheriting "crear" from Surtido does not allow more than viewing', async () => {
    const surtidoCreator = user({ surtido: { ordenes: 'crear' } })
    expect(await run(find('GET /overview'), surtidoCreator)).toBe(200)
    expect(await run(find('POST /assign'), surtidoCreator)).toBe(403)
    expect(await run(find('POST /complete'), surtidoCreator)).toBe(403)
  })

  it('an explicit setting wins over the inherited one (complete without reopen)', async () => {
    const limited = user({ surtido: { ordenes: 'actualizar' }, valor_anadido: { completar: 'actualizar', reabrir: 'sin_acceso' } })
    expect(await run(find('POST /complete'), limited)).toBe(200)
    expect(await run(find('POST /reopen'), limited)).toBe(403)
  })

  it('unauthenticated requests are rejected and admins pass', async () => {
    expect(await run(find('POST /complete'), undefined)).toBe(401)
    expect(await run(find('POST /reopen'), { id: 1, es_admin_tenant: true, permisos: {} })).toBe(200)
  })

  it('the status lookup is open to Despacho and Rastreo readers', async () => {
    expect(await run(find('GET /status'), user({ despacho: { validar: 'ver' } }))).toBe(200)
    expect(await run(find('GET /status'), user({ inventario: { rastreo: 'ver' } }))).toBe(200)
  })
})
