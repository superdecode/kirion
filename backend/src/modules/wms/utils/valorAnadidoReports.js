// Productividad de Valor Anadido. Se deriva de va_orders (status = 'completed'): al reabrir
// una orden deja de contar y al completarla otra vez cuenta una sola vez. Cada orden reparte
// 1/n entre sus n integrantes; los numeros se calculan en numeric y se redondean solo al mostrar.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

export function isDateKey(value) {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function addDaysToKey(dateKey, days) {
  const d = new Date(`${dateKey}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Lunes de la semana (lunes a domingo) que contiene la fecha. */
export function weekStartOf(dateKey) {
  const dow = new Date(`${dateKey}T00:00:00Z`).getUTCDay() // 0 domingo
  return addDaysToKey(dateKey, -((dow + 6) % 7))
}

// Etiquetas menos lo descontado al completar parcial. Si hay varias etiquetas por caja se descuenta en proporcion.
// Sin dato sigue siendo NULL (GREATEST ignora los NULL y lo volveria 0).
const NET_BOX_LABELS = `CASE WHEN COALESCE(o.cajas_etiquetas, o.cajas) IS NOT NULL THEN GREATEST(COALESCE(o.cajas_etiquetas, o.cajas) - CASE WHEN o.cajas > 0
             THEN round(COALESCE(o.cajas_etiquetas, o.cajas)::numeric * o.cajas_descontadas / o.cajas)
             ELSE o.cajas_descontadas END, 0)::int END`

// Ordenes completadas en [inicio, fin) segun el dia en la zona del almacen.
const DONE_CTE = `
  done AS (
    SELECT o.outbound_order_no, o.completed_at,
           CASE WHEN COALESCE(o.etiqueta_cajas, o.auto_cajas, true) THEN ${NET_BOX_LABELS} END AS cajas,
           CASE WHEN COALESCE(o.sku_etiquetas, o.piezas) IS NOT NULL
                THEN GREATEST(COALESCE(o.sku_etiquetas, o.piezas) - o.sku_descontadas, 0) END AS piezas, o.team_nombre, o.members,
           jsonb_array_length(o.members) AS n,
           (o.completed_at AT TIME ZONE $2)::date AS day
      FROM va_orders o
     WHERE o.tenant_id = $1 AND o.status = 'completed' AND jsonb_array_length(o.members) > 0
       AND o.completed_at >= ($3::date)::timestamp AT TIME ZONE $2
       AND o.completed_at <  ($4::date)::timestamp AT TIME ZONE $2
  ),
  credits AS (
    SELECT d.*, (m.value->>'id')::int AS operador_id, m.value->>'nombre' AS nombre
      FROM done d CROSS JOIN LATERAL jsonb_array_elements(d.members) AS m(value)
  )`

/**
 * Creditos por persona y dia en [from, toExclusive). Devuelve ademas el total real de
 * ordenes completadas del periodo, para comprobar que la suma por persona coincide.
 */
export async function productivityByPersonDay(run, tenantId, tz, from, toExclusive) {
  const params = [tenantId, tz, from, toExclusive]
  // En secuencia: un cliente de transaccion no admite consultas simultaneas.
  const people = await run(
      `WITH ${DONE_CTE}
       SELECT operador_id, max(nombre) AS nombre, day::text AS day,
              sum(1.0 / n)::text AS ordenes,
              sum(cajas::numeric / n)::text AS cajas,
              sum(piezas / n)::text AS piezas,
              count(*) FILTER (WHERE n = 1)::int AS individuales,
              count(*) FILTER (WHERE n > 1)::int AS equipo
         FROM credits GROUP BY operador_id, day ORDER BY operador_id, day`,
      params,
  )
  const totals = await run(
    `WITH ${DONE_CTE}
     SELECT count(*)::int AS ordenes, sum(cajas)::text AS cajas, sum(piezas)::text AS piezas FROM done`,
    params,
  )
  const pending = await run(
    `SELECT (m.value->>'id')::int AS operador_id, max(m.value->>'nombre') AS nombre, count(*)::int AS asignadas
       FROM va_orders o CROSS JOIN LATERAL jsonb_array_elements(o.members) AS m(value)
      WHERE o.tenant_id = $1 AND o.status = 'assigned'
      GROUP BY 1`,
    [tenantId],
  )
  return { rows: people.rows, totals: totals.rows[0], pending: pending.rows }
}

/** Detalle de las ordenes de una persona en el periodo. */
export async function personOrders(run, tenantId, tz, surtidorId, from, toExclusive) {
  const { rows } = await run(
    `WITH ${DONE_CTE}
     SELECT outbound_order_no, completed_at, day::text AS day, n, team_nombre,
            (1.0 / n)::text AS ordenes, (cajas::numeric / n)::text AS cajas, (piezas / n)::text AS piezas,
            (SELECT string_agg(x.value->>'nombre', ', ' ORDER BY x.value->>'nombre')
               FROM jsonb_array_elements(credits.members) AS x(value)
              WHERE (x.value->>'id')::int <> credits.operador_id) AS con
       FROM credits WHERE operador_id = $5 ORDER BY completed_at DESC`,
    [tenantId, tz, from, toExclusive, surtidorId],
  )
  return rows
}

const num = (value) => (value === null || value === undefined ? null : Number(value))

/** Vista del dia: una fila por persona, mayor a menor, con total general. */
export function buildDayView({ rows, totals, pending }) {
  const people = new Map()
  for (const r of rows) {
    people.set(r.operador_id, {
      operador_id: r.operador_id, nombre: r.nombre, ordenes: Number(r.ordenes), cajas: num(r.cajas),
      piezas: num(r.piezas), individuales: r.individuales, equipo: r.equipo, asignadas: 0,
    })
  }
  for (const p of pending) {
    const row = people.get(p.operador_id)
    if (row) row.asignadas = p.asignadas
    else people.set(p.operador_id, { operador_id: p.operador_id, nombre: p.nombre, ordenes: 0, cajas: null, piezas: null, individuales: 0, equipo: 0, asignadas: p.asignadas })
  }
  const list = [...people.values()].sort((a, b) => b.ordenes - a.ordenes || a.nombre.localeCompare(b.nombre, 'es'))
  return { people: list, total: { ordenes: totals?.ordenes ?? 0, cajas: num(totals?.cajas), piezas: num(totals?.piezas) } }
}

/** Vista de la semana: una fila por persona, una columna por dia, total semanal y por dia. */
export function buildWeekView({ rows, totals }, weekStart) {
  const days = Array.from({ length: 7 }, (_, i) => addDaysToKey(weekStart, i))
  const people = new Map()
  for (const r of rows) {
    if (!people.has(r.operador_id)) people.set(r.operador_id, { operador_id: r.operador_id, nombre: r.nombre, days: {}, total: { ordenes: 0, cajas: null, piezas: null } })
    const person = people.get(r.operador_id)
    const cell = { ordenes: Number(r.ordenes), cajas: num(r.cajas), piezas: num(r.piezas) }
    person.days[r.day] = cell
    person.total.ordenes += cell.ordenes
    for (const key of ['cajas', 'piezas']) if (cell[key] !== null) person.total[key] = (person.total[key] ?? 0) + cell[key]
  }
  const list = [...people.values()].sort((a, b) => b.total.ordenes - a.total.ordenes || a.nombre.localeCompare(b.nombre, 'es'))
  const dayTotals = Object.fromEntries(days.map((d) => [d, { ordenes: 0, cajas: null, piezas: null }]))
  for (const p of list) for (const [d, cell] of Object.entries(p.days)) {
    dayTotals[d].ordenes += cell.ordenes
    for (const key of ['cajas', 'piezas']) if (cell[key] !== null) dayTotals[d][key] = (dayTotals[d][key] ?? 0) + cell[key]
  }
  return { days, people: list, dayTotals, total: { ordenes: totals?.ordenes ?? 0, cajas: num(totals?.cajas), piezas: num(totals?.piezas) } }
}

/** Ordenes completadas en [from, toExclusive) con lo que se etiqueto en cada una. */
export async function completedForSummary(run, tenantId, tz, from, toExclusive) {
  const { rows } = await run(
    `SELECT (o.completed_at AT TIME ZONE $2)::date::text AS day, o.members,
            CASE WHEN COALESCE(o.etiqueta_cajas, o.auto_cajas, true) THEN COALESCE(${NET_BOX_LABELS}, 0) ELSE 0 END AS box_labels,
            COALESCE(o.etiqueta_sku, o.auto_sku, false) AS sku_on,
            COALESCE(o.sku_codigo, o.auto_sku_codigo) AS sku_code,
            CASE WHEN o.sku_etiquetas IS NOT NULL THEN GREATEST(o.sku_etiquetas - o.sku_descontadas, 0) END AS sku_etiquetas
       FROM va_orders o
      WHERE o.tenant_id = $1 AND o.status = 'completed' AND jsonb_array_length(o.members) > 0
        AND o.completed_at >= ($3::date)::timestamp AT TIME ZONE $2
        AND o.completed_at <  ($4::date)::timestamp AT TIME ZONE $2`,
    [tenantId, tz, from, toExclusive],
  )
  return rows
}

const emptyDay = () => ({ ordenes: 0, etiquetasCaja: 0, etiquetasSku: 0, skuSinCantidad: 0, skus: new Set(), personas: new Set() })

/**
 * Resumen por dia. Productividad del dia = (etiquetas de caja + etiquetas de SKU) / personas que
 * completaron ese dia. La del periodo es la media de los dias con trabajo.
 */
export function buildSummary(rows, from, to) {
  const days = new Map()
  for (let d = from; d <= to; d = addDaysToKey(d, 1)) days.set(d, emptyDay())
  const skus = new Set()
  const people = new Map()
  for (const row of rows) {
    const day = days.get(row.day)
    if (!day) continue
    const boxes = Number(row.box_labels) || 0
    const skuLabels = row.sku_on ? Number(row.sku_etiquetas) || 0 : 0
    day.ordenes += 1
    day.etiquetasCaja += boxes
    day.etiquetasSku += skuLabels
    if (row.sku_on) {
      if (row.sku_etiquetas === null || row.sku_etiquetas === undefined) day.skuSinCantidad += 1
      for (const code of String(row.sku_code ?? '').split(',').map((c) => c.trim()).filter(Boolean)) { day.skus.add(code); skus.add(code) }
    }
    for (const m of row.members) {
      day.personas.add(m.id)
      const p = people.get(m.id) ?? { operador_id: m.id, nombre: m.nombre, ordenes: 0, etiquetas: 0 }
      people.set(m.id, { ...p, ordenes: p.ordenes + 1 / row.members.length, etiquetas: p.etiquetas + (boxes + skuLabels) / row.members.length })
    }
  }
  const list = [...days].map(([date, d]) => {
    const total = d.etiquetasCaja + d.etiquetasSku
    return {
      date, ordenes: d.ordenes, etiquetasCaja: d.etiquetasCaja, skus: d.skus.size, etiquetasSku: d.etiquetasSku,
      etiquetas: total, personas: d.personas.size, productividad: d.personas.size ? total / d.personas.size : null,
      skuSinCantidad: d.skuSinCantidad,
    }
  })
  const sum = (key) => list.reduce((acc, d) => acc + d[key], 0)
  const worked = list.filter((d) => d.personas > 0)
  return {
    days: list,
    people: [...people.values()].sort((a, b) => b.ordenes - a.ordenes || a.nombre.localeCompare(b.nombre, 'es')),
    total: {
      ordenes: sum('ordenes'), etiquetasCaja: sum('etiquetasCaja'), skus: skus.size, etiquetasSku: sum('etiquetasSku'),
      etiquetas: sum('etiquetas'), personas: people.size, skuSinCantidad: sum('skuSinCantidad'),
      productividad: worked.length ? worked.reduce((acc, d) => acc + d.productividad, 0) / worked.length : null,
    },
  }
}
