/**
 * Conteo mensual del limite de plan de Surtido: seguimientos de orden creados este mes.
 * Compartido por la captura (wms.routes.js) y la importacion.
 */
export const SURTIDO_COUNT_QUERY = `SELECT COUNT(*) FROM pick_order_tracking WHERE tenant_id = $1 AND created_at >= date_trunc('month', now())`
