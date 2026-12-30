// Decisiones al completar una orden de Valor Anadido: cajas que siguen en rastreo (completa o parcial)
// y ordenes canceladas en Surtido (si se proceso o no).

const isCount = (value) => Number.isInteger(value) && value >= 0

/** Respuesta del usuario. Lo que no es valido se ignora: el servidor vuelve a preguntar. */
export function normalizeDecision(input) {
  if (!input || typeof input !== 'object') return null
  const procesada = typeof input.procesada === 'boolean' ? { procesada: input.procesada } : {}
  if (input.tipo === 'total') return { ...procesada, tipo: 'total' }
  const cajas = input.cajas_descontadas ?? 0
  const sku = input.sku_descontadas ?? 0
  if (input.tipo === 'parcial' && isCount(cajas) && isCount(sku) && cajas + sku > 0) {
    return { ...procesada, tipo: 'parcial', cajas_descontadas: cajas, sku_descontadas: sku }
  }
  return Object.keys(procesada).length > 0 ? procesada : null
}

/**
 * Cajas de la orden que aun no aparecen. Manda el ultimo registro de Rastreo de cada caja; lo que Surtido
 * marco en rastreo o faltante solo cuenta si Rastreo no tiene esa caja (Surtido no se actualiza al localizarla).
 */
export async function findMissingBoxes(run, tenantId, obc) {
  const { rows } = await run(
    `WITH tracked AS (
       SELECT DISTINCT ON (key) key, box_code, estado_caja
         FROM (SELECT regexp_replace(upper(rc.box_code), '[^A-Z0-9]', '', 'g') AS key, rc.box_code, rc.estado_caja, rc.created_at
                 FROM rastreo_cajas rc JOIN rastreo_ordenes ro ON ro.id = rc.rastreo_orden_id AND ro.tenant_id = rc.tenant_id
                WHERE rc.tenant_id = $1 AND ro.outbound_order_no = $2) c
        ORDER BY key, created_at DESC),
     flagged AS (
       SELECT DISTINCT ON (key) key, box_code
         FROM (SELECT regexp_replace(upper(box_code), '[^A-Z0-9]', '', 'g') AS key, box_code
                 FROM pick_box_status
                WHERE tenant_id = $1 AND outbound_order_no = $2 AND estado IN ('rastreo', 'faltante')) f
        ORDER BY key, box_code)
     SELECT box_code FROM tracked WHERE estado_caja IN ('pendiente', 'no_encontrada')
     UNION ALL
     SELECT box_code FROM flagged WHERE key NOT IN (SELECT key FROM tracked)
     ORDER BY box_code`,
    [tenantId, obc],
  )
  return rows.map((r) => r.box_code)
}

/**
 * Compara lo que hay que decidir con lo que ya se respondio.
 * Devuelve { result } si hay que detenerse (preguntar o rechazar) o { completion } con lo que se guarda.
 */
export async function resolveCompletion(run, ctx, { order, row, cancelled }) {
  const { obc, decision } = order
  if (cancelled && decision?.procesada === false) return { result: { obc, ok: false, code: 'not_processed' } }
  const boxes = await findMissingBoxes(run, ctx.tenantId, obc)
  const missing = boxes.length > 0 || row?.anomalia_motivo === 'material_no_encontrado'
  const askCancelled = cancelled && decision?.procesada !== true
  const cajas = order.cajas ?? row?.cajas ?? null
  const sku = row?.sku_etiquetas ?? null
  if (askCancelled || (missing && !decision?.tipo)) {
    return { result: { obc, ok: false, code: 'needs_decision', cancelled: askCancelled, falta_material: missing, cajas_faltantes: boxes, cajas, sku_etiquetas: sku } }
  }
  const partial = missing && decision.tipo === 'parcial'
  const lessBoxes = partial ? decision.cajas_descontadas : 0
  const lessSku = partial ? decision.sku_descontadas : 0
  if ((cajas !== null && lessBoxes > cajas) || (sku !== null && lessSku > sku)) return { result: { obc, ok: false, code: 'invalid_discount' } }
  const reason = [
    cancelled && 'Cancelada en Surtido: sí se procesó',
    partial && `Parcial: se descuentan ${lessBoxes} cajas y ${lessSku} etiquetas SKU`,
    missing && !partial && 'Total: se cuenta completa',
    boxes.length > 0 && `Cajas en rastreo: ${boxes.join(', ')}`,
  ].filter(Boolean).join('. ')
  return { completion: { tipo: missing ? decision.tipo : null, lessBoxes, lessSku, reason: reason || null } }
}
