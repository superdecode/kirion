import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import express from 'express'
import pg from 'pg'

// Prueba de punta a punta de las rutas HTTP contra un Postgres de PRUEBA (ver valorAnadidoDb.test.js).
// Usa SET LOCAL ROLE va_app (rol sin ser dueno) para que las politicas RLS por tenant SI se apliquen.
vi.mock('../config/database.js', () => ({
  UUID_RE: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  isDatabaseUnavailableError: () => false,
}))
vi.mock('../shared/middleware/auth.js', () => ({
  authenticateToken: (req, res, next) => next(),
  loadFullUser: (req, res, next) => { req.fullUser = JSON.parse(req.headers['x-test-user']); next() },
  auditLog: vi.fn().mockResolvedValue(undefined),
}))

const url = process.env.VA_TEST_DATABASE_URL

describe.skipIf(!url)('Valor Anadido HTTP', () => {
  let pool, server, base, tenantId, otherTenant
  const ids = {}
  const admin = { id: 7, nombre_completo: 'SUPERVISOR', es_admin_tenant: true, permisos: {}, zona_horaria: 'America/Mexico_City' }
  const nobody = { id: 8, nombre_completo: 'NADIE', es_admin_tenant: false, permisos: {} }

  const withTenant = async (tid, fn) => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL ROLE va_app')
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tid])
      const out = await fn(client)
      await client.query('COMMIT')
      return out
    } catch (err) { await client.query('ROLLBACK'); throw err } finally { client.release() }
  }
  const call = async (method, path, body, user = admin) => {
    const res = await fetch(`${base}${path}`, {
      method, headers: { 'content-type': 'application/json', 'x-test-user': JSON.stringify(user) },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, body: await res.json() }
  }
  const ord = (obc, extra = {}) => ({ obc, requiere_etiquetado: true, cajas: 6, ...extra })

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 4 })
    tenantId = (await pool.query('INSERT INTO tenants DEFAULT VALUES RETURNING id')).rows[0].id
    otherTenant = (await pool.query('INSERT INTO tenants DEFAULT VALUES RETURNING id')).rows[0].id
    for (const name of ['ANA', 'LUIS', 'ROSA']) {
      ids[name] = (await pool.query('INSERT INTO va_operadores (tenant_id, nombre) VALUES ($1, $2) RETURNING id', [tenantId, name])).rows[0].id
    }
    const { default: router } = await import('../modules/wms/routes/valorAnadido.routes.js')
    const app = express()
    app.use(express.json())
    app.use((req, res, next) => {
      req.tenantId = tenantId
      req.tQuery = (text, params) => withTenant(tenantId, (c) => c.query(text, params))
      req.tTransaction = (cb) => withTenant(tenantId, cb)
      next()
    })
    app.use('/va', router)
    await new Promise((resolve) => { server = app.listen(0, resolve) })
    base = `http://127.0.0.1:${server.address().port}/va`
  })
  afterAll(async () => { await new Promise((r) => server.close(r)); await pool.end() })

  it('manages its own operators, separate from the Surtido pickers', async () => {
    const created = await call('POST', '/operators', { nombre: 'sofia' })
    expect(created.status).toBe(201)
    expect(created.body.data.nombre).toBe('SOFIA')
    expect((await call('POST', '/operators', { nombre: 'Sofia' })).status).toBe(409)
    expect((await call('POST', '/operators', { nombre: 'X' }, nobody)).status).toBe(403)
    const id = created.body.data.id
    expect((await call('PUT', `/operators/${id}`, { nombre: 'sofia r' })).body.data.nombre).toBe('SOFIA R')
    expect((await call('DELETE', `/operators/${id}`)).status).toBe(200)
    expect((await call('GET', '/operators')).body.data.map((o) => o.nombre)).toEqual(['ANA', 'LUIS', 'ROSA'])
    const pickers = await pool.query('SELECT count(*)::int AS n FROM pick_surtidores WHERE tenant_id = $1', [tenantId])
    expect(pickers.rows[0].n).toBe(0)
  })

  it('configures what gets labeled, keeps notes and locks the config once completed', async () => {
    const config = { etiqueta_cajas: false, etiqueta_sku: true, sku_codigo: 'SXMX1', sku_etiquetas: 40, cajas: 6 }
    expect((await call('PUT', '/orders/CFG1/config', config, nobody)).status).toBe(403)
    expect((await call('PUT', '/orders/CFG1/config', { ...config, sku_etiquetas: 1.5 })).status).toBe(400)
    expect((await call('PUT', '/orders/CFG1/config', config)).body.data.code).toBe('config_saved')
    expect((await call('POST', '/orders/CFG1/notes', { nota: 'Falta rollo' })).status).toBe(201)
    expect((await call('POST', '/orders/CFG1/notes', { nota: '  ' })).status).toBe(400)
    const row = (await call('GET', '/overview')).body.data.orders.find((o) => o.outbound_order_no === 'CFG1')
    expect(row).toMatchObject({ requiere_etiquetado: true, etiqueta_cajas: false, etiqueta_sku: true, sku_etiquetas: 40 })
    const events = (await call('GET', '/orders/CFG1/events')).body.data
    expect(events.map((e) => e.action)).toEqual(['note', 'config'])
    await call('POST', '/assign', { orders: [ord('CFG1')], operator_ids: [ids.ANA] })
    const off = { etiqueta_cajas: false, etiqueta_sku: false }
    expect((await call('PUT', '/orders/CFG1/config', off)).body.data.code).toBe('has_assignee')
    await call('POST', '/complete', { orders: [ord('CFG1')] })
    expect((await call('PUT', '/orders/CFG1/config', config)).body.data.code).toBe('already_completed')
  })

  it('requires a note to flag an anomaly, which stays open for tracking without blocking completion or productivity', async () => {
    const credited = async () => (await call('GET', '/productivity')).body.data.total.ordenes
    await call('POST', '/assign', { orders: [ord('AN1')], operator_ids: [ids.ANA] })
    expect((await call('POST', '/orders/AN1/anomaly', { motivo: 'material_no_encontrado', nota: ' ' })).status).toBe(400)
    expect((await call('POST', '/orders/AN1/anomaly', { motivo: 'x', nota: 'nada' })).status).toBe(400)
    expect((await call('POST', '/orders/AN1/anomaly', { motivo: 'otro', nota: 'No hay rollo' })).body.data.code).toBe('anomaly_saved')
    const before = await credited()
    const done = await call('POST', '/complete', { orders: [ord('AN1')] })
    expect(done.body.data.results[0]).toMatchObject({ ok: true, code: 'completed', warning: 'anomaly' })
    expect(await credited()).toBe(before + 1)
    const row = (await call('GET', '/overview')).body.data.orders.find((o) => o.outbound_order_no === 'AN1')
    expect(row).toMatchObject({ status: 'completed', anomalia_motivo: 'otro', anomalia_nota: 'No hay rollo' })
    expect((await call('POST', '/orders/AN1/anomaly/resolve', {})).body.data.code).toBe('anomaly_resolved')
    expect(await credited()).toBe(before + 1)
  })

  it('counts a completed order whatever its Surtido status is', async () => {
    const credited = async () => (await call('GET', '/productivity')).body.data.total.ordenes
    await pool.query("INSERT INTO pick_order_tracking (tenant_id, outbound_order_no, status) VALUES ($1, 'SU1', 'pending_assignment')", [tenantId])
    const before = await credited()
    await call('POST', '/assign', { orders: [ord('SU1')], operator_ids: [ids.ANA] })
    expect((await call('POST', '/complete', { orders: [ord('SU1')] })).body.data.results[0].code).toBe('completed')
    expect(await credited()).toBe(before + 1)
  })

  describe('completing with boxes still being tracked', () => {
    const day = async () => (await call('GET', '/productivity')).body.data.total
    const complete = async (obc, decision, extra = {}) =>
      (await call('POST', '/complete', { orders: [ord(obc, { cajas: 10, ...(decision ? { decision } : {}) })], ...extra })).body.data.results[0]
    const track = async (obc, boxes) => {
      const { rows } = await pool.query('INSERT INTO rastreo_ordenes (tenant_id, outbound_order_no) VALUES ($1, $2) RETURNING id', [tenantId, obc])
      for (const [code, estado] of boxes) {
        await pool.query('INSERT INTO rastreo_cajas (tenant_id, rastreo_orden_id, box_code, box_code_normalized, estado_caja) VALUES ($1, $2, $3, $3, $4)', [tenantId, rows[0].id, code, estado])
      }
    }
    const assign = (obc) => call('POST', '/assign', { orders: [ord(obc, { cajas: 10 })], operator_ids: [ids.ANA] })

    it('asks first and writes nothing; located boxes and boxes already in Rastreo are not repeated', async () => {
      await assign('PQ1')
      await track('PQ1', [['BX1', 'pendiente'], ['BX2', 'no_encontrada'], ['BX3', 'localizada'], ['BX4', 'cancelada']])
      await pool.query(`INSERT INTO pick_box_status (tenant_id, outbound_order_no, box_code, estado)
        VALUES ($1, 'PQ1', 'BX-1', 'rastreo'), ($1, 'PQ1', 'BX3', 'rastreo'), ($1, 'PQ1', 'BX9', 'faltante'), ($1, 'PQ1', 'BX8', 'validada')`, [tenantId])
      const res = await complete('PQ1')
      expect(res).toMatchObject({ ok: false, code: 'needs_decision', cancelled: false, cajas: 10 })
      expect(res.cajas_faltantes).toEqual(['BX1', 'BX2', 'BX9'])
      const row = (await call('GET', '/overview')).body.data.orders.find((o) => o.outbound_order_no === 'PQ1')
      expect(row.status).toBe('assigned')
    })

    it('partial discounts the missing boxes, total counts them all, and reopening clears the discount', async () => {
      const before = await day()
      expect(await complete('PQ1', { tipo: 'parcial', cajas_descontadas: 11 })).toMatchObject({ ok: false, code: 'invalid_discount' })
      expect((await complete('PQ1', { tipo: 'parcial', cajas_descontadas: 3 })).code).toBe('completed')
      let now = await day()
      expect([now.ordenes - before.ordenes, now.cajas - before.cajas]).toEqual([1, 7])
      const { date } = (await call('GET', '/productivity')).body.data
      const summary = (await call('GET', `/productivity/summary?from=${date}&to=${date}`)).body.data
      expect(summary.total.etiquetasCaja).toBe(now.cajas)
      const event = (await call('GET', '/orders/PQ1/events')).body.data[0]
      expect(event).toMatchObject({ action: 'complete' })
      expect(event.reason).toContain('BX1, BX2, BX9')
      await call('POST', '/reopen', { obc: 'PQ1', reason: 'aparecieron' })
      const row = (await call('GET', '/overview')).body.data.orders.find((o) => o.outbound_order_no === 'PQ1')
      expect(row).toMatchObject({ completado_tipo: null, cajas_descontadas: 0 })
      expect((await complete('PQ1', { tipo: 'total' })).code).toBe('completed')
      now = await day()
      expect(now.cajas - before.cajas).toBe(10)
    })

    it('discounts SKU labels, and box labels in proportion when there are several per box', async () => {
      await call('PUT', '/orders/PQ2/config', { etiqueta_cajas: true, cajas_etiquetas: 20, etiqueta_sku: true, sku_codigo: 'S', sku_etiquetas: 100, cajas: 10 })
      await assign('PQ2')
      await track('PQ2', [['BY1', 'pendiente']])
      expect(await complete('PQ2')).toMatchObject({ code: 'needs_decision', sku_etiquetas: 100 })
      const before = await day()
      expect((await complete('PQ2', { tipo: 'parcial', cajas_descontadas: 1, sku_descontadas: 101 })).code).toBe('invalid_discount')
      expect((await complete('PQ2', { tipo: 'parcial', cajas_descontadas: 1, sku_descontadas: 10 })).code).toBe('completed')
      const now = await day()
      expect([now.cajas - before.cajas, now.piezas - before.piezas]).toEqual([18, 90])
    })

    it('keeps unknown quantities as unknown instead of zero', async () => {
      await call('POST', '/assign', { orders: [{ obc: 'PQ5' }], operator_ids: [ids.ANA] })
      await call('POST', '/complete', { orders: [{ obc: 'PQ5' }] })
      const detail = (await call('GET', `/productivity/person/${ids.ANA}?from=2000-01-01&to=2100-01-01`)).body.data
      expect(detail.find((o) => o.outbound_order_no === 'PQ5')).toMatchObject({ cajas: null, piezas: null })
    })

    it('asks when the open anomaly is missing material even without boxes in Rastreo', async () => {
      await assign('PQ3')
      await call('POST', '/orders/PQ3/anomaly', { motivo: 'material_no_encontrado', nota: 'faltan' })
      expect(await complete('PQ3')).toMatchObject({ code: 'needs_decision', cajas_faltantes: [] })
      expect((await complete('PQ3', { tipo: 'total' })).code).toBe('completed')
    })

    it('a cancelled order asks if it was processed: no leaves it out, yes assigns, completes and counts', async () => {
      await pool.query("INSERT INTO pick_order_tracking (tenant_id, outbound_order_no, status) VALUES ($1, 'PQ4', 'cancelled')", [tenantId])
      expect(await complete('PQ4')).toMatchObject({ code: 'needs_decision', cancelled: true })
      const before = await day()
      expect((await complete('PQ4', { procesada: false })).code).toBe('not_processed')
      expect((await day()).ordenes).toBe(before.ordenes)
      expect((await call('GET', '/orders/PQ4/events')).body.data[0].reason).toContain('no se proces')
      expect((await complete('PQ4', { procesada: true })).code).toBe('no_assignee')
      expect((await complete('PQ4', { procesada: true }, { assign_with: { operator_ids: [ids.ANA] } })).code).toBe('completed')
      expect((await day()).ordenes).toBe(before.ordenes + 1)
    })
  })

  it('lets "crear" assign new orders but not reassign them', async () => {
    const creator = { id: 7, es_admin_tenant: false, permisos: { valor_anadido: { asignar: 'crear' } } }
    const first = await call('POST', '/assign', { orders: [ord('LV1')], operator_ids: [ids.ANA] }, creator)
    expect(first.body.data.results[0].code).toBe('assigned')
    const again = await call('POST', '/assign', { orders: [ord('LV1')], operator_ids: [ids.LUIS] }, creator)
    expect(again.body.data.results[0].code).toBe('no_permission')
  })

  it('rejects users without permission with 403 and does not write anything', async () => {
    const res = await call('POST', '/assign', { orders: [ord('H0')], operator_ids: [ids.ANA] }, nobody)
    expect(res.status).toBe(403)
    expect((await call('GET', '/overview')).body.data.orders.some((o) => o.outbound_order_no === 'H0')).toBe(false)
  })

  it('assigns by id (names come from the server), completes once and reports the repeat', async () => {
    const a = await call('POST', '/assign', { orders: [ord('H1'), ord('H2')], operator_ids: [ids.ANA] })
    expect(a.body.data.results.map((r) => r.code)).toEqual(['assigned', 'assigned'])
    const c1 = await call('POST', '/complete', { orders: [ord('H1')] })
    expect(c1.body.data.results[0]).toMatchObject({ ok: true, code: 'completed', operador: 'ANA' })
    const c2 = await call('POST', '/complete', { orders: [ord('H1'), ord('H1')] })
    expect(c2.body.data.results).toHaveLength(1) // la lista se depura de duplicados
    expect(c2.body.data.results[0]).toMatchObject({ ok: false, code: 'already_completed', operador: 'ANA' })
  })

  it('accepts a pasted list and reports each order', async () => {
    const res = await call('POST', '/complete', { list: 'H2, H3\tH2\nH9' })
    const codes = Object.fromEntries(res.body.data.results.map((r) => [r.obc, r.code]))
    expect(codes).toEqual({ H2: 'completed', H3: 'no_assignee', H9: 'no_assignee' })
  })

  it('rejects unknown operators and empty teams', async () => {
    expect((await call('POST', '/assign', { orders: [ord('H4')], operator_ids: [999999] })).status).toBe(400)
    expect((await call('POST', '/assign', { orders: [ord('H4')] })).status).toBe(400)
  })

  it('saved teams: create, assign several orders, edit without touching old orders, deactivate', async () => {
    const created = await call('POST', '/teams', { nombre: 'equipo a', operator_ids: [ids.ANA, ids.LUIS, ids.ROSA] })
    expect(created.status).toBe(201)
    const teamId = created.body.data.id
    expect((await call('POST', '/teams', { nombre: 'EQUIPO A', operator_ids: [ids.ANA] })).status).toBe(409)
    const a = await call('POST', '/assign', { orders: [ord('T1'), ord('T2')], team_id: teamId })
    expect(a.body.data.results.every((r) => r.ok)).toBe(true)
    await call('POST', '/complete', { orders: [ord('T1')] })
    await call('PUT', `/teams/${teamId}`, { nombre: 'EQUIPO A', operator_ids: [ids.ANA] })
    const overview = (await call('GET', '/overview')).body.data.orders
    expect(overview.find((o) => o.outbound_order_no === 'T1').members).toHaveLength(3)
    expect(overview.find((o) => o.outbound_order_no === 'T2').members).toHaveLength(3)
    expect((await call('DELETE', `/teams/${teamId}`)).status).toBe(200)
    expect((await call('GET', '/teams')).body.data).toHaveLength(0)
    expect((await call('GET', '/teams?all=1')).body.data).toHaveLength(1)
  })

  it('productivity: a three-person order credits a third each and totals match', async () => {
    const day = (await call('GET', '/productivity?view=day')).body.data
    const t1 = day.people.map((p) => p.ordenes)
    const sum = day.people.reduce((acc, p) => acc + p.ordenes, 0)
    expect(sum).toBeCloseTo(day.total.ordenes, 9)
    expect(t1.length).toBeGreaterThanOrEqual(3)
    const week = (await call('GET', '/productivity?view=week')).body.data
    expect(week.days).toHaveLength(7)
    expect(week.total.ordenes).toBe(day.total.ordenes)
    const detail = (await call('GET', `/productivity/person/${ids.LUIS}?from=2000-01-01&to=2100-01-01`)).body.data
    const t1row = detail.find((r) => r.outbound_order_no === 'T1')
    expect(Number(t1row.ordenes)).toBeCloseTo(1 / 3, 12)
    expect(t1row.con).toBe('ANA, ROSA')
    expect((await call('GET', '/productivity?date=2026-02-30')).status).toBe(400)
  })

  it('reopen needs a reason and permission, and the productivity is credited once', async () => {
    expect((await call('POST', '/reopen', { obc: 'H1' })).status).toBe(400)
    const viewer = { id: 9, nombre_completo: 'V', es_admin_tenant: false, permisos: { surtido: { ordenes: 'ver' } } }
    expect((await call('POST', '/reopen', { obc: 'H1', reason: 'x' }, viewer)).status).toBe(403)
    const before = (await call('GET', '/productivity?view=day')).body.data.total.ordenes
    expect((await call('POST', '/reopen', { obc: 'H1', reason: 'escaneo por error' })).body.data.results[0].code).toBe('reopened')
    expect((await call('GET', '/productivity?view=day')).body.data.total.ordenes).toBe(before - 1)
    await call('POST', '/complete', { orders: [ord('H1')] })
    await call('POST', '/complete', { orders: [ord('H1')] })
    expect((await call('GET', '/productivity?view=day')).body.data.total.ordenes).toBe(before)
    const events = (await call('GET', '/orders/H1/events')).body.data.map((e) => e.action)
    expect(events).toEqual(['complete', 'reopen', 'complete', 'assign']) // la segunda lectura no duplica el registro
  })

  it('status lookup and members update', async () => {
    const s = (await call('GET', '/status?obcs=T2,H1,NOPE')).body.data
    expect(s.map((r) => r.outbound_order_no).sort()).toEqual(['H1', 'T2'])
    const m = await call('POST', '/members', { obc: 'T2', operator_ids: [ids.ANA, ids.LUIS], reason: 'ROSA falto' })
    expect(m.body.data.results[0].code).toBe('members_updated')
  })

  it('RLS: another tenant sees nothing of this tenant', async () => {
    const rows = await withTenant(otherTenant, (c) => c.query('SELECT count(*)::int AS n FROM va_orders'))
    expect(rows.rows[0].n).toBe(0)
    const mine = await withTenant(tenantId, (c) => c.query('SELECT count(*)::int AS n FROM va_orders'))
    expect(mine.rows[0].n).toBeGreaterThan(0)
  })
})
