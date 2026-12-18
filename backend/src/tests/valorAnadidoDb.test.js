import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import pg from 'pg'
import {
  assignOrders, completeOrder, reopenOrder, unassignOrders, updateOrderMembers, findBlockedOrders,
} from '../modules/wms/utils/valorAnadidoStore.js'
import { productivityByPersonDay, personOrders, buildDayView } from '../modules/wms/utils/valorAnadidoReports.js'

// Tablas que usa: tenants, va_operadores, pick_order_tracking, dispatch_folios,
// dispatch_folio_orders, configuraciones y las de la migracion 131.
// Corre contra un Postgres de PRUEBA con la migracion 131 aplicada. Sin VA_TEST_DATABASE_URL
// se omite (nunca apuntar a produccion).
const url = process.env.VA_TEST_DATABASE_URL
const TZ = 'America/Mexico_City'

describe.skipIf(!url)('Valor Anadido sobre Postgres', () => {
  let pool
  let tenantId
  const people = {}
  const ctx = () => ({ tenantId, userId: 7, userNombre: 'SUPERVISOR' })
  const orders = (...codes) => codes.map((obc) => ({ obc, requiere_etiquetado: true, cajas: 6, piezas: null }))
  const asOne = (name) => ({ members: [{ id: people[name], nombre: name }], kind: 'individual' })
  const asTeam = (...names) => ({
    members: names.map((n) => ({ id: people[n], nombre: n })), kind: 'team', teamNombre: 'EQUIPO A',
  })
  // Cada llamada usa su propia transaccion, como req.tTransaction.
  const tx = async (fn) => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const out = await fn((sql, params) => client.query(sql, params))
      await client.query('COMMIT')
      return out
    } catch (err) { await client.query('ROLLBACK'); throw err } finally { client.release() }
  }
  const status = async (obc) => (await pool.query('SELECT * FROM va_orders WHERE tenant_id = $1 AND outbound_order_no = $2', [tenantId, obc])).rows[0]

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 6 })
    tenantId = (await pool.query('INSERT INTO tenants DEFAULT VALUES RETURNING id')).rows[0].id
    for (const name of ['ANA', 'LUIS', 'ROSA']) {
      people[name] = (await pool.query('INSERT INTO va_operadores (tenant_id, nombre) VALUES ($1, $2) RETURNING id', [tenantId, name])).rows[0].id
    }
  })
  afterAll(async () => {
    await pool.query('DELETE FROM va_order_events WHERE tenant_id = $1', [tenantId])
    await pool.query('DELETE FROM va_orders WHERE tenant_id = $1', [tenantId])
    await pool.end()
  })

  it('assigns several orders to one operator and then reassigns keeping history', async () => {
    const res = await tx((run) => assignOrders(run, ctx(), { orders: orders('A1', 'A2'), ...asOne('ANA') }))
    expect(res.map((r) => r.code)).toEqual(['assigned', 'assigned'])
    await tx((run) => assignOrders(run, ctx(), { orders: orders('A1'), ...asOne('LUIS') }))
    expect((await status('A1')).members[0].nombre).toBe('LUIS')
    const events = (await pool.query('SELECT action FROM va_order_events WHERE tenant_id = $1 AND outbound_order_no = $2 ORDER BY id', [tenantId, 'A1'])).rows
    expect(events.map((e) => e.action)).toEqual(['assign', 'reassign'])
  })

  it('unassign returns the order to pending and keeps the history', async () => {
    await tx((run) => assignOrders(run, ctx(), { orders: orders('U1'), ...asOne('ANA') }))
    const [res] = await tx((run) => unassignOrders(run, ctx(), ['U1']))
    expect(res.code).toBe('unassigned')
    expect((await status('U1')).status).toBe('pending')
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM va_order_events WHERE tenant_id = $1 AND outbound_order_no = $2', [tenantId, 'U1'])
    expect(rows[0].n).toBe(2)
  })

  it('completes with one scan, never twice, and says who and when', async () => {
    await tx((run) => assignOrders(run, ctx(), { orders: orders('C1'), ...asOne('ANA') }))
    const first = await tx((run) => completeOrder(run, ctx(), orders('C1')[0]))
    expect(first.code).toBe('completed')
    const second = await tx((run) => completeOrder(run, ctx(), orders('C1')[0]))
    expect(second).toMatchObject({ ok: false, code: 'already_completed', operador: 'ANA' })
    expect(second.completed_at).toBeTruthy()
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM va_order_events WHERE tenant_id = $1 AND outbound_order_no = 'C1' AND action = 'complete'", [tenantId])
    expect(rows[0].n).toBe(1)
  })

  it('registers a single completion when two users scan at the same time', async () => {
    await tx((run) => assignOrders(run, ctx(), { orders: orders('R1'), ...asOne('ROSA') }))
    const results = await Promise.all([1, 2, 3].map(() => tx((run) => completeOrder(run, ctx(), orders('R1')[0]))))
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.filter((r) => r.code === 'already_completed')).toHaveLength(2)
  })

  it('does not complete orders without operator, but can assign and complete them together', async () => {
    const none = await tx((run) => completeOrder(run, ctx(), orders('N1')[0]))
    expect(none.code).toBe('no_assignee')
    expect(await status('N1')).toBeUndefined()
    const both = await tx((run) => completeOrder(run, ctx(), orders('N1')[0], asOne('LUIS')))
    expect(both).toMatchObject({ ok: true, operador: 'LUIS' })
  })

  it('rejects orders that do not need labeling, are cancelled or were dispatched', async () => {
    const noReq = await tx((run) => completeOrder(run, ctx(), { obc: 'X1', requiere_etiquetado: false }))
    expect(noReq.code).toBe('no_requiere')
    await pool.query("INSERT INTO pick_order_tracking (tenant_id, outbound_order_no, status) VALUES ($1, 'X2', 'cancelled')", [tenantId])
    const folio = (await pool.query("INSERT INTO dispatch_folios (tenant_id, estado) VALUES ($1, 'cerrado') RETURNING id", [tenantId])).rows[0].id
    await pool.query("INSERT INTO dispatch_folio_orders (tenant_id, folio_id, outbound_order_no) VALUES ($1, $2, 'X3')", [tenantId, folio])
    const blocked = await tx((run) => findBlockedOrders(run, tenantId, ['X2', 'X3', 'X4']))
    expect(Object.fromEntries(blocked)).toEqual({ X2: 'cancelled', X3: 'dispatched' })
    const res = await tx((run) => assignOrders(run, ctx(), { orders: orders('X2', 'X3', 'X4'), ...asOne('ANA') }))
    expect(res.map((r) => r.code)).toEqual(['cancelled', 'dispatched', 'assigned'])
  })

  it('a team order credits one third to each of three people and still counts one order', async () => {
    await tx((run) => assignOrders(run, ctx(), { orders: [{ obc: 'T1', requiere_etiquetado: true, cajas: 6, piezas: 120 }], ...asTeam('ANA', 'LUIS', 'ROSA') }))
    await tx((run) => completeOrder(run, ctx(), { obc: 'T1' }))
    const day = await tx((run) => productivityByPersonDay(run, tenantId, TZ, '2000-01-01', '2100-01-01'))
    const t1 = (await personOrders((s, p) => pool.query(s, p), tenantId, TZ, people.ANA, '2000-01-01', '2100-01-01')).find((o) => o.outbound_order_no === 'T1')
    expect(Number(t1.ordenes)).toBeCloseTo(1 / 3, 12)
    expect(Number(t1.piezas)).toBeCloseTo(40, 12)
    expect(Number(t1.cajas)).toBeCloseTo(2, 12)
    expect(t1.con).toBe('LUIS, ROSA')
    const view = buildDayView(day)
    const sum = view.people.reduce((acc, p) => acc + p.ordenes, 0)
    expect(sum).toBeCloseTo(view.total.ordenes, 9)
  })

  it('changing the members of a saved team does not touch orders already assigned', async () => {
    const team = (await pool.query("INSERT INTO va_teams (tenant_id, nombre) VALUES ($1, 'EQUIPO GUARDADO') RETURNING id", [tenantId])).rows[0].id
    await pool.query('INSERT INTO va_team_members (team_id, tenant_id, operador_id) VALUES ($1, $2, $3), ($1, $2, $4)', [team, tenantId, people.ANA, people.LUIS])
    await tx((run) => assignOrders(run, ctx(), { orders: orders('S1'), ...asTeam('ANA', 'LUIS'), teamId: team }))
    await tx((run) => completeOrder(run, ctx(), { obc: 'S1' }))
    const before = (await personOrders((s, p) => pool.query(s, p), tenantId, TZ, people.ANA, '2000-01-01', '2100-01-01')).find((o) => o.outbound_order_no === 'S1')
    await pool.query('DELETE FROM va_team_members WHERE team_id = $1 AND operador_id = $2', [team, people.LUIS])
    await pool.query('INSERT INTO va_team_members (team_id, tenant_id, operador_id) VALUES ($1, $2, $3)', [team, tenantId, people.ROSA])
    const after = (await personOrders((s, p) => pool.query(s, p), tenantId, TZ, people.ANA, '2000-01-01', '2100-01-01')).find((o) => o.outbound_order_no === 'S1')
    expect(after).toEqual(before)
    expect((await status('S1')).members.map((m) => m.nombre)).toEqual(['ANA', 'LUIS'])
  })

  it('adjusting members before completing is logged and changes the split', async () => {
    await tx((run) => assignOrders(run, ctx(), { orders: orders('M1'), ...asTeam('ANA', 'LUIS', 'ROSA') }))
    const res = await tx((run) => updateOrderMembers(run, ctx(), { obc: 'M1', members: [{ id: people.ANA, nombre: 'ANA' }, { id: people.LUIS, nombre: 'LUIS' }], reason: 'ROSA falto' }))
    expect(res.code).toBe('members_updated')
    await tx((run) => completeOrder(run, ctx(), { obc: 'M1' }))
    const ana = (await personOrders((s, p) => pool.query(s, p), tenantId, TZ, people.ANA, '2000-01-01', '2100-01-01')).find((o) => o.outbound_order_no === 'M1')
    expect(Number(ana.ordenes)).toBeCloseTo(0.5, 12)
    const ev = (await pool.query("SELECT reason FROM va_order_events WHERE tenant_id = $1 AND outbound_order_no = 'M1' AND action = 'members_update'", [tenantId])).rows
    expect(ev[0].reason).toBe('ROSA falto')
    const late = await tx((run) => updateOrderMembers(run, ctx(), { obc: 'M1', members: [{ id: people.ANA, nombre: 'ANA' }] }))
    expect(late.code).toBe('already_completed')
  })

  it('reopening removes the credit and completing again credits it once', async () => {
    const total = async () => buildDayView(await tx((run) => productivityByPersonDay(run, tenantId, TZ, '2000-01-01', '2100-01-01'))).total.ordenes
    await tx((run) => assignOrders(run, ctx(), { orders: orders('P1'), ...asOne('ROSA') }))
    const base = await total()
    await tx((run) => completeOrder(run, ctx(), { obc: 'P1' }))
    expect(await total()).toBe(base + 1)
    expect((await tx((run) => reopenOrder(run, ctx(), { obc: 'P1', reason: 'error de escaneo' }))).code).toBe('reopened')
    expect(await total()).toBe(base)
    await tx((run) => completeOrder(run, ctx(), { obc: 'P1' }))
    await tx((run) => completeOrder(run, ctx(), { obc: 'P1' }))
    expect(await total()).toBe(base + 1)
    expect((await status('P1')).reopen_count).toBe(1)
    expect((await tx((run) => reopenOrder(run, ctx(), { obc: 'NOPE', reason: 'x' }))).code).toBe('not_found')
  })

  it('report totals match the completed orders of the same period', async () => {
    const data = await tx((run) => productivityByPersonDay(run, tenantId, TZ, '2000-01-01', '2100-01-01'))
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM va_orders WHERE tenant_id = $1 AND status = 'completed'", [tenantId])
    expect(data.totals.ordenes).toBe(rows[0].n)
    const credited = data.rows.reduce((acc, r) => acc + Number(r.ordenes), 0)
    expect(credited).toBeCloseTo(rows[0].n, 9)
    const none = await tx((run) => productivityByPersonDay(run, tenantId, TZ, '1990-01-01', '1990-01-02'))
    expect(none.totals.ordenes).toBe(0)
  })
})
