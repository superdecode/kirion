import { operatorLabel, describeLabelConfig } from './valorAnadido.js'
import { resolveCompletion } from './valorAnadidoDecision.js'

// Acceso a datos de Valor Anadido. Todas las funciones reciben `run(sql, params)` (un
// cliente de transaccion con el tenant ya fijado) y `ctx` = { tenantId, userId, userNombre }.
// Toda transicion de estado bloquea la fila (FOR UPDATE): una doble lectura o dos usuarios
// a la vez se serializan y el segundo ve la orden ya completada.

const EVENT_SQL = `
  INSERT INTO va_order_events
    (tenant_id, outbound_order_no, action, from_status, to_status, members, team_nombre,
     operador_nombres, actor_user_id, actor_nombre, reason)
  VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`

async function logEvent(run, ctx, { obc, action, from, to, members, teamNombre, reason }) {
  await run(EVENT_SQL, [
    ctx.tenantId, obc, action, from ?? null, to ?? null, JSON.stringify(members ?? []),
    teamNombre ?? null, operatorLabel(members), ctx.userId ?? null, ctx.userNombre ?? null, reason ?? null,
  ])
}

async function lockOrder(run, tenantId, obc) {
  const { rows } = await run(
    'SELECT * FROM va_orders WHERE tenant_id = $1 AND outbound_order_no = $2 FOR UPDATE',
    [tenantId, obc],
  )
  return rows[0] ?? null
}

/**
 * Ordenes canceladas: no se pueden asignar, y solo se completan si se confirma que se procesaron. Una orden ya despachada si se puede completar:
 * el etiquetado se registra aunque el embarque haya salido antes.
 */
export async function findBlockedOrders(run, tenantId, obcs) {
  if (obcs.length === 0) return new Map()
  const { rows } = await run(
    `SELECT o.obc,
            (SELECT t.status FROM pick_order_tracking t
              WHERE t.tenant_id = $1 AND t.outbound_order_no = o.obc) AS tracking_status
       FROM unnest($2::text[]) AS o(obc)`,
    [tenantId, obcs],
  )
  const blocked = new Map()
  for (const row of rows) {
    if (row.tracking_status === 'cancelled') blocked.set(row.obc, 'cancelled')
  }
  return blocked
}

/** Ordenes con un embarque ya salido. Solo informativo: no impide asignar ni completar. */
export async function isOrderDispatched(run, tenantId, obc) {
  const { rows } = await run(
    `SELECT EXISTS (SELECT 1 FROM dispatch_folio_orders fo
                      JOIN dispatch_folios f ON f.id = fo.folio_id
                     WHERE fo.tenant_id = $1 AND fo.outbound_order_no = $2
                       AND f.estado <> 'cancelado' AND f.deleted_at IS NULL AND fo.estado <> 'devolucion'
                       AND (f.estado = 'cerrado' OR fo.estado IN ('cargado', 'entregado'))) AS dispatched`,
    [tenantId, obc],
  )
  return rows[0]?.dispatched === true
}

function completedInfo(row) {
  return {
    completed_at: row.completed_at,
    operador: operatorLabel(row.members),
    registrado_por: row.completed_by_nombre,
  }
}

/**
 * Asigna (o reasigna) ordenes a un operador o equipo. Devuelve un resultado por orden;
 * un error en una no detiene las demas.
 */
export async function assignOrders(run, ctx, { orders, members, kind, teamId = null, teamNombre = null, allowCancelled = false }) {
  const blocked = allowCancelled ? new Map() : await findBlockedOrders(run, ctx.tenantId, orders.map((o) => o.obc))
  const results = []
  for (const order of orders) {
    if (order.requiere_etiquetado === false) { results.push({ obc: order.obc, ok: false, code: 'no_requiere' }); continue }
    if (blocked.has(order.obc)) { results.push({ obc: order.obc, ok: false, code: blocked.get(order.obc) }); continue }
    await run(
      `INSERT INTO va_orders (tenant_id, outbound_order_no, requiere_etiquetado, cajas, piezas)
       VALUES ($1, $2, true, $3, $4) ON CONFLICT (tenant_id, outbound_order_no) DO NOTHING`,
      [ctx.tenantId, order.obc, order.cajas, order.piezas],
    )
    const row = await lockOrder(run, ctx.tenantId, order.obc)
    if (row.status === 'completed') {
      results.push({ obc: order.obc, ok: false, code: 'already_completed', ...completedInfo(row) })
      continue
    }
    if (row.requiere_etiquetado === false) { results.push({ obc: order.obc, ok: false, code: 'no_requiere' }); continue }
    if (row.status === 'assigned' && ctx.canReassign === false) { results.push({ obc: order.obc, ok: false, code: 'no_permission' }); continue }
    await run(
      `UPDATE va_orders
          SET status = 'assigned', assignee_kind = $3, team_id = $4, team_nombre = $5, members = $6::jsonb,
              cajas = COALESCE($7, cajas), piezas = COALESCE($8, piezas),
              auto_cajas = COALESCE($11, auto_cajas), auto_sku = COALESCE($12, auto_sku),
              auto_sku_codigo = COALESCE($13, auto_sku_codigo),
              assigned_at = now(), assigned_by_user_id = $9, assigned_by_nombre = $10, updated_at = now()
        WHERE id = $1 AND tenant_id = $2`,
      [row.id, ctx.tenantId, kind, teamId, teamNombre, JSON.stringify(members),
        order.cajas, order.piezas, ctx.userId ?? null, ctx.userNombre ?? null,
        order.auto_cajas ?? null, order.auto_sku ?? null, order.auto_sku_codigo ?? null],
    )
    await logEvent(run, ctx, {
      obc: order.obc, action: row.status === 'assigned' ? 'reassign' : 'assign',
      from: row.status, to: 'assigned', members, teamNombre,
    })
    results.push({ obc: order.obc, ok: true, code: 'assigned' })
  }
  return results
}

/** Quita la asignacion (la orden vuelve a pendiente); el historial se conserva. */
export async function unassignOrders(run, ctx, obcs) {
  const results = []
  for (const obc of obcs) {
    const row = await lockOrder(run, ctx.tenantId, obc)
    if (!row) { results.push({ obc, ok: false, code: 'not_found' }); continue }
    if (row.status === 'completed') { results.push({ obc, ok: false, code: 'already_completed', ...completedInfo(row) }); continue }
    if (row.status === 'pending') { results.push({ obc, ok: false, code: 'not_assigned' }); continue }
    await run(
      `UPDATE va_orders
          SET status = 'pending', assignee_kind = NULL, team_id = NULL, team_nombre = NULL,
              members = '[]'::jsonb, assigned_at = NULL, assigned_by_user_id = NULL,
              assigned_by_nombre = NULL, updated_at = now()
        WHERE id = $1 AND tenant_id = $2`,
      [row.id, ctx.tenantId],
    )
    await logEvent(run, ctx, { obc, action: 'unassign', from: 'assigned', to: 'pending', members: row.members, teamNombre: row.team_nombre })
    results.push({ obc, ok: true, code: 'unassigned' })
  }
  return results
}

/**
 * Cambia los integrantes de una orden asignada (alguien falto o se sumo) antes de completarla.
 * No toca el equipo guardado ni otras ordenes.
 */
export async function updateOrderMembers(run, ctx, { obc, members, reason }) {
  const row = await lockOrder(run, ctx.tenantId, obc)
  if (!row) return { obc, ok: false, code: 'not_found' }
  if (row.status === 'completed') return { obc, ok: false, code: 'already_completed', ...completedInfo(row) }
  if (row.status !== 'assigned') return { obc, ok: false, code: 'not_assigned' }
  await run(
    `UPDATE va_orders SET members = $3::jsonb, updated_at = now() WHERE id = $1 AND tenant_id = $2`,
    [row.id, ctx.tenantId, JSON.stringify(members)],
  )
  await logEvent(run, ctx, { obc, action: 'members_update', from: 'assigned', to: 'assigned', members, teamNombre: row.team_nombre, reason })
  return { obc, ok: true, code: 'members_updated' }
}

/**
 * Completa una orden. Una sola lectura la cierra y acredita a todos sus integrantes.
 * `assignWith` ({ members, kind, teamId, teamNombre }) permite asignar y completar una orden
 * sin operador en el mismo paso.
 * Con cajas en rastreo o cancelada en Surtido devuelve `needs_decision` sin escribir nada; la respuesta llega
 * en `order.decision`.
 * Una anormalidad abierta es solo rastreo: no impide completar ni acreditar, y sigue abierta hasta resolverla.
 */
export async function completeOrder(run, ctx, order, assignWith = null) {
  const { obc } = order
  let row = await lockOrder(run, ctx.tenantId, obc)
  // Con registro manda lo guardado; sin registro, lo que calculo el cliente.
  const requiere = row ? row.requiere_etiquetado : order.requiere_etiquetado
  if (requiere === false) return { obc, ok: false, code: 'no_requiere' }
  if (row?.status === 'completed') return { obc, ok: false, code: 'already_completed', ...completedInfo(row) }
  const cancelled = (await findBlockedOrders(run, ctx.tenantId, [obc])).has(obc)
  const { result, completion } = await resolveCompletion(run, ctx, { order, row, cancelled })
  if (result?.code === 'not_processed') await addNote(run, ctx, obc, 'Cancelada en Surtido: no se procesó, no cuenta en productividad')
  if (result) return result
  if (!row || row.status === 'pending') {
    if (!assignWith) return { obc, ok: false, code: 'no_assignee' }
    const [assigned] = await assignOrders(run, ctx, { orders: [order], ...assignWith, allowCancelled: cancelled })
    if (!assigned.ok) return assigned
    row = await lockOrder(run, ctx.tenantId, obc)
  }
  const { rows } = await run(
    `UPDATE va_orders
        SET status = 'completed', completed_at = now(), completed_by_user_id = $3, completed_by_nombre = $4,
            cajas = COALESCE($5, cajas), piezas = COALESCE($6, piezas),
            auto_cajas = COALESCE($7, auto_cajas), auto_sku = COALESCE($8, auto_sku),
            auto_sku_codigo = COALESCE($9, auto_sku_codigo),
            completado_tipo = $10, cajas_descontadas = $11, sku_descontadas = $12, updated_at = now()
      WHERE id = $1 AND tenant_id = $2 AND status = 'assigned'
      RETURNING members, team_nombre, completed_at, anomalia_at`,
    [row.id, ctx.tenantId, ctx.userId ?? null, ctx.userNombre ?? null, order.cajas ?? null, order.piezas ?? null,
      order.auto_cajas ?? null, order.auto_sku ?? null, order.auto_sku_codigo ?? null,
      completion.tipo, completion.lessBoxes, completion.lessSku],
  )
  if (rows.length === 0) return { obc, ok: false, code: 'already_completed' }
  await logEvent(run, ctx, { obc, action: 'complete', from: 'assigned', to: 'completed', members: rows[0].members, teamNombre: rows[0].team_nombre, reason: completion.reason })
  // Avisos informativos: el etiquetado se registra igual con anormalidad abierta o embarque ya salido.
  const dispatched = await isOrderDispatched(run, ctx.tenantId, obc)
  const warning = rows[0].anomalia_at ? 'anomaly' : dispatched ? 'dispatched' : undefined
  return { obc, ok: true, code: 'completed', completed_at: rows[0].completed_at, operador: operatorLabel(rows[0].members), members: rows[0].members, ...(warning ? { warning } : {}) }
}

/** Reabre una orden completada por error. Retira su productividad porque deja de estar completada. */
export async function reopenOrder(run, ctx, { obc, reason }) {
  const row = await lockOrder(run, ctx.tenantId, obc)
  if (!row) return { obc, ok: false, code: 'not_found' }
  if (row.status !== 'completed') return { obc, ok: false, code: 'not_completed' }
  await run(
    `UPDATE va_orders
        SET status = 'assigned', completed_at = NULL, completed_by_user_id = NULL, completed_by_nombre = NULL,
            completado_tipo = NULL, cajas_descontadas = 0, sku_descontadas = 0,
            reopen_count = reopen_count + 1, updated_at = now()
      WHERE id = $1 AND tenant_id = $2`,
    [row.id, ctx.tenantId],
  )
  await logEvent(run, ctx, { obc, action: 'reopen', from: 'completed', to: 'assigned', members: row.members, teamNombre: row.team_nombre, reason })
  return { obc, ok: true, code: 'reopened' }
}

/**
 * Guarda que se etiqueta en una orden. Una orden completada no cambia (cambiaria la
 * productividad ya acreditada): primero se reabre.
 */
export async function saveLabelConfig(run, ctx, obc, config) {
  const requiere = config.etiqueta_cajas || config.etiqueta_sku
  await run(
    `INSERT INTO va_orders (tenant_id, outbound_order_no, requiere_etiquetado, cajas)
     VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, outbound_order_no) DO NOTHING`,
    [ctx.tenantId, obc, requiere, config.cajas],
  )
  const row = await lockOrder(run, ctx.tenantId, obc)
  if (row.status === 'completed') return { obc, ok: false, code: 'already_completed', ...completedInfo(row) }
  if (row.status === 'assigned' && !requiere) return { obc, ok: false, code: 'has_assignee' }
  await run(
    `UPDATE va_orders
        SET requiere_etiquetado = $3, etiqueta_cajas = $4, cajas_etiquetas = $5, etiqueta_sku = $6,
            sku_codigo = $7, sku_etiquetas = $8, cajas = COALESCE($9, cajas), updated_at = now()
      WHERE id = $1 AND tenant_id = $2`,
    [row.id, ctx.tenantId, requiere, config.etiqueta_cajas, config.cajas_etiquetas, config.etiqueta_sku,
      config.sku_codigo, config.sku_etiquetas, config.cajas],
  )
  await logEvent(run, ctx, { obc, action: 'config', from: row.status, to: row.status, members: row.members, teamNombre: row.team_nombre, reason: describeLabelConfig(config) })
  return { obc, ok: true, code: 'config_saved' }
}

/** Las notas quedan en el historial de la orden: no se editan ni se borran. */
export async function addNote(run, ctx, obc, note) {
  await logEvent(run, ctx, { obc, action: 'note', members: [], reason: note })
}

/** Marca una anormalidad para rastreo: no cambia el estado de la orden ni impide completarla. */
export async function markAnomaly(run, ctx, order, { motivo, nota }) {
  const { obc } = order
  await run(
    `INSERT INTO va_orders (tenant_id, outbound_order_no, requiere_etiquetado, cajas)
     VALUES ($1, $2, true, $3) ON CONFLICT (tenant_id, outbound_order_no) DO NOTHING`,
    [ctx.tenantId, obc, order.cajas ?? null],
  )
  const row = await lockOrder(run, ctx.tenantId, obc)
  if (row.status === 'completed') return { obc, ok: false, code: 'already_completed', ...completedInfo(row) }
  await run(
    `UPDATE va_orders SET anomalia_motivo = $3, anomalia_nota = $4, anomalia_at = now(), anomalia_por = $5, updated_at = now()
      WHERE id = $1 AND tenant_id = $2`,
    [row.id, ctx.tenantId, motivo, nota, ctx.userNombre ?? null],
  )
  await logEvent(run, ctx, { obc, action: 'anomaly', from: row.status, to: row.status, members: row.members, teamNombre: row.team_nombre, reason: nota })
  return { obc, ok: true, code: 'anomaly_saved' }
}

export async function resolveAnomaly(run, ctx, obc, nota) {
  const row = await lockOrder(run, ctx.tenantId, obc)
  if (!row?.anomalia_at) return { obc, ok: false, code: 'no_anomaly' }
  await run(
    `UPDATE va_orders SET anomalia_motivo = NULL, anomalia_nota = NULL, anomalia_at = NULL, anomalia_por = NULL, updated_at = now()
      WHERE id = $1 AND tenant_id = $2`,
    [row.id, ctx.tenantId],
  )
  await logEvent(run, ctx, { obc, action: 'anomaly_resolved', from: row.status, to: row.status, members: row.members, teamNombre: row.team_nombre, reason: nota })
  return { obc, ok: true, code: 'anomaly_resolved' }
}

const ETIQUETADO_COLUMNS = `outbound_order_no, requiere_etiquetado, status, assignee_kind, team_nombre, members,
  assigned_at, assigned_by_nombre, completed_at, completed_by_nombre, reopen_count, anomalia_motivo, anomalia_at`

/** Estado de etiquetado de ordenes concretas (una fila por orden con registro). */
export async function getEtiquetadoForOrders(run, tenantId, obcs) {
  const list = [...new Set((obcs ?? []).filter(Boolean))].slice(0, 200)
  if (list.length === 0) return []
  const { rows } = await run(
    `SELECT ${ETIQUETADO_COLUMNS} FROM va_orders WHERE tenant_id = $1 AND outbound_order_no = ANY($2::text[])`,
    [tenantId, list],
  )
  return rows
}

/**
 * Igual que getEtiquetadoForOrders pero nunca falla: Rastreo y Despacho deben seguir
 * funcionando igual si la tabla aun no existe o la base esta lenta.
 */
export async function getEtiquetadoSafe(run, tenantId, obcs) {
  try {
    return await getEtiquetadoForOrders(run, tenantId, obcs)
  } catch (err) {
    console.error('[valor-anadido] etiquetado lookup skipped:', err.message)
    return []
  }
}
