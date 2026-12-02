import { vi, describe, it, expect, beforeEach } from 'vitest'
import { makeAbortingClient } from './helpers/abortingClient.js'

vi.mock('../config/database.js', () => ({
  query: vi.fn(() => { throw new Error('sin base en pruebas') }),
  isDatabaseUnavailableError: () => false,
}))
const auditLog = vi.fn()
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, res, next) => next(),
  loadFullUser: (req, res, next) => next(),
  auditLog: (...args) => auditLog(...args),
}))
vi.mock('../shared/middleware/permissions.js', () => ({
  requirePermission: vi.fn(() => (req, res, next) => next()),
  requireAnyPermission: vi.fn(() => (req, res, next) => next()),
}))

const { default: router } = await import('../modules/despacho/routes/folios.routes.js')
const createHandler = router.stack.find((l) => l.route?.path === '/' && l.route.methods.post).route.stack.at(-1).handle

const BODY = { conductor_id: 'c1', unidad_id: 'u1', fecha_salida: '2026-12-01', tipo: 'por_orden', orders: [{ outbound_order_no: 'ORD1' }] }

// Folios del dia que ya existen (para la cuenta) y choques 23505 que provoca el INSERT.
function insertHandler({ collisions = 0, existing = 0, conflicts = [], failWith = null, usage = { limit: null, used: 0 } }) {
  const left = { value: collisions }
  return (text, params, state) => {
    if (text.includes('FOR UPDATE OF t')) return { rows: [{ lim: usage.limit }] }
    if (text.includes('date_trunc')) return { rows: [{ count: String(usage.used) }] }
    if (text.includes('folio_numero LIKE')) return { rows: [{ count: String(existing), max_seq: existing + 20 }] }
    if (text.includes('DISTINCT ON (fo.outbound_order_no)')) return { rows: conflicts }
    if (!text.includes('INSERT INTO dispatch_folios')) return null
    if (failWith) { state.aborted = true; throw failWith }
    if (left.value > 0) {
      left.value -= 1
      state.aborted = true
      throw Object.assign(new Error('duplicate key'), { code: '23505' })
    }
    return { rows: [{ id: 'f1', tenant_id: params[1], folio_numero: params[0], estado: 'borrador' }] }
  }
}

function makeReq(client, body = BODY) {
  return {
    tenantId: 't1', user: { id: 7 }, fullUser: { zona_horaria: 'America/Mexico_City' }, body,
    tQuery: vi.fn(async () => { throw new Error('el numero ya no se calcula fuera de la transaccion') }),
    tTransaction: vi.fn(async (cb) => cb(client)),
  }
}

async function post(opts, body) {
  const { client, state } = makeAbortingClient({ handlers: [insertHandler(opts)] })
  state.seq = (opts.existing || 0) + 20 // el cliente falso contesta MAX(CAST...) con este valor
  const req = makeReq(client, body)
  const res = { code: 200, body: null, status(c) { this.code = c; return this }, json(b) { this.body = b; return this } }
  await createHandler(req, res)
  return { res, state, req }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/despacho/folios (capture) uses the shared numbered insert (M4)', () => {
  it('computes the number inside the transaction and returns the same shape as before', async () => {
    const { res, state, req } = await post({ existing: 7 })
    expect(res.code).toBe(201)
    expect(res.body).toMatchObject({ folio: { id: 'f1', folio_numero: expect.stringMatching(/^DSP-\d{8}-08$/) }, orders_added: 1 })
    expect(req.tQuery).not.toHaveBeenCalled()
    expect(state.log.some((q) => q.startsWith('SAVEPOINT'))).toBe(true)
    expect(state.log.some((q) => q.startsWith('RELEASE SAVEPOINT'))).toBe(true)
    expect(auditLog).toHaveBeenCalledWith(req, 'DESPACHO_FOLIO_CREATE', 'dispatch_folio', 'f1',
      { folio_numero: res.body.folio.folio_numero, tipo: 'por_orden', orders_added: 1 })
  })

  it('writes the same columns and values as before (number first)', async () => {
    const { client, state } = makeAbortingClient({ handlers: [insertHandler({})] })
    const req = makeReq(client, { ...BODY, notas: '', destino: '', validar_etiquetado: false })
    await createHandler(req, { status() { return this }, json() {} })
    const insert = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO dispatch_folios'))
    expect(insert[0]).toMatch(/\(folio_numero, tenant_id, conductor_id, unidad_id, operador_id, fecha_salida, notas, tipo, destino, validar_etiquetado\)/)
    expect(insert[0]).toContain('RETURNING *')
    expect(insert[1].slice(1)).toEqual(['t1', 'c1', 'u1', 7, '2026-12-01', null, 'por_orden', null, false])
    expect(state.log.some((q) => q.includes("SET estado = CASE WHEN $3::int > 0 THEN 'en_proceso'"))).toBe(true)
  })

  it('survives two 23505 in a row: the transaction is aborted after each, the savepoint saves it', async () => {
    const { res, state } = await post({ collisions: 2, existing: 3 })
    expect(res.code).toBe(201)
    // Intentos 2 y 3 parten del numero mas alto en uso (MAX = existing + 20).
    expect(res.body.folio.folio_numero).toMatch(/-24$/)
    expect(state.log.filter((q) => q.startsWith('ROLLBACK TO SAVEPOINT'))).toHaveLength(2)
    expect(state.log.some((q) => q.includes('DISTINCT ON'))).toBe(true) // the orders step ran after the retries
  })

  it('without the savepoint a plain retry would fail: the fake client proves the abort is real', async () => {
    const { client } = makeAbortingClient({ handlers: [insertHandler({ collisions: 1 })] })
    await expect(client.query('INSERT INTO dispatch_folios (folio_numero) VALUES ($1)', ['x'])).rejects.toMatchObject({ code: '23505' })
    await expect(client.query('SELECT 1')).rejects.toThrow(/current transaction is aborted/)
  })

  it('maps another database error to the same 500 as before', async () => {
    const { res } = await post({ failWith: Object.assign(new Error('boom'), { code: '23503' }) })
    expect(res.code).toBe(500)
    expect(res.body).toEqual({ error: 'Error creando folio' })
    expect(auditLog).not.toHaveBeenCalled()
  })

  it('keeps the 409 mapping when an order is already in an active folio', async () => {
    const conflicts = [{ outbound_order_no: 'ORD1', reason: 'folio', folio_numero: 'DSP-OLD-01' }]
    const { res } = await post({ conflicts })
    expect(res.code).toBe(409)
    expect(res.body).toMatchObject({ code: 'ORDER_ALREADY_IN_ACTIVE_FOLIO', folio_numero: 'DSP-OLD-01', codes: ['ORD1'] })
  })

  it('keeps the 400 for missing fields and the 402 for a full plan', async () => {
    const missing = await post({}, { ...BODY, unidad_id: null })
    expect(missing.res.code).toBe(400)
    expect(missing.req.tTransaction).not.toHaveBeenCalled()
    const full = await post({ usage: { used: 5, limit: 5 } })
    expect(full.state.log.some((sql) => sql.includes('INSERT INTO dispatch_folios'))).toBe(false)
    expect(full.res.code).toBe(402)
    expect(full.res.body).toMatchObject({ code: 'PLAN_LIMIT_REACHED', used: 5, limit: 5 })
  })
})

it('locks the same tenant scope as import and checks the quota before creating a folio', async () => {
  const { res, state } = await post({})
  expect(res.code).toBe(201)
  const lock = state.log.findIndex((sql) => sql.includes('pg_advisory_xact_lock'))
  const quota = state.log.findIndex((sql) => sql.includes('FOR UPDATE OF t'))
  const insert = state.log.findIndex((sql) => sql.includes('INSERT INTO dispatch_folios'))
  expect(lock).toBeGreaterThanOrEqual(0)
  expect(quota).toBeGreaterThan(lock)
  expect(insert).toBeGreaterThan(quota)
})
