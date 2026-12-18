import { Router } from 'express'
import { authenticateToken, loadFullUser } from '../../../shared/middleware/auth.js'
import { requireAnyPermission } from '../../../shared/middleware/permissions.js'

const router = Router()

const MAX_SCANS = 1000
const MAX_REJECTIONS = 500
const OBC_RE = /^[A-Za-z0-9._-]{3,64}$/

// Resumen de Rastreo de la orden (folio, estado y cajas por estado); null si la orden no tiene rastreo.
// Es un dato complementario: si falla no debe tumbar el detalle de Surtido.
async function loadRastreo(req, obc) {
  try {
    const ordenRes = await req.tQuery(
      `SELECT id, folio, estado, created_at, updated_at
         FROM rastreo_ordenes
        WHERE tenant_id = $1 AND outbound_order_no = $2
        ORDER BY created_at DESC LIMIT 1`,
      [req.tenantId, obc])
    const orden = ordenRes.rows[0]
    if (!orden) return null
    const cajasRes = await req.tQuery(
      `SELECT box_code, estado_caja
         FROM rastreo_cajas WHERE tenant_id = $1 AND rastreo_orden_id = $2
        LIMIT 5000`,
      [req.tenantId, orden.id])
    const cajas = {}
    for (const r of cajasRes.rows) cajas[r.estado_caja] = (cajas[r.estado_caja] || 0) + 1
    return {
      folio: orden.folio, estado: orden.estado, created_at: orden.created_at, updated_at: orden.updated_at,
      cajas: {
        total: cajasRes.rows.length, by_estado: cajas,
        items: cajasRes.rows.map((r) => ({ code: r.box_code, estado: r.estado_caja })),
      },
    }
  } catch (err) {
    console.error('despacho/surtido-validacion rastreo error:', err.message)
    return null
  }
}

// GET /api/despacho/surtido-validacion/:obc
// Registros de validacion de Surtido de una orden, para consultarlos desde Despacho sin entrar a Surtido:
// escaneos validos (fecha, persona, ubicacion, codigo de caja) y rechazos.
router.get('/:obc',
  authenticateToken, loadFullUser,
  requireAnyPermission([
    { modulePath: 'despacho.validar', action: 'ver' },
    { modulePath: 'despacho.folios', action: 'ver' },
    { modulePath: 'despacho.ordenes', action: 'ver' },
  ]),
  async (req, res) => {
    const obc = String(req.params.obc || '').trim()
    if (!OBC_RE.test(obc)) return res.status(400).json({ success: false, error: 'Orden inválida' })
    try {
      const [eventsRes, rejectionsRes] = await req.tTransaction((client) => Promise.all([
        client.query(
          `SELECT e.id, e.scanned_code, e.normalized_code, e.scan_result, COALESCE(e.quantity, 1) AS quantity,
                  e.scanned_at, e.tarima_ref, bt.ubicacion_nota,
                  COALESCE(ue.nombre_completo, us.nombre_completo) AS operator_nombre
             FROM pick_events e
             JOIN pick_sessions s ON s.id = e.session_id
             LEFT JOIN usuarios ue ON ue.id = e.operator_id
             LEFT JOIN usuarios us ON us.id = s.operator_id
             LEFT JOIN pick_batch_tarimas bt
               ON bt.batch_id = s.batch_id AND bt.tenant_id = s.tenant_id AND bt.tarima_ref = e.tarima_ref
            WHERE s.tenant_id = $1 AND s.outbound_order_no = $2
            ORDER BY e.scanned_at DESC
            LIMIT ${MAX_SCANS}`,
          [req.tenantId, obc]),
        client.query(
          `SELECT r.id, r.scanned_code, r.normalized_code, r.reason, r.scanned_at, r.tarima_ref,
                  u.nombre_completo AS operator_nombre
             FROM pick_rejections r
             LEFT JOIN usuarios u ON u.id = r.operator_id
            WHERE r.tenant_id = $1 AND r.related_order_no = $2
            ORDER BY r.scanned_at DESC
            LIMIT ${MAX_REJECTIONS}`,
          [req.tenantId, obc]),
      ]))

      // Ubicacion de inventario como respaldo cuando la tarima no trae nota de ubicacion.
      const codes = [...new Set(eventsRes.rows.flatMap((r) => [r.scanned_code, r.normalized_code]).filter(Boolean).map((c) => String(c).toLowerCase()))]
      const locations = {}
      if (codes.length > 0) {
        const locRes = await req.tQuery(
          `SELECT DISTINCT ON (code) code, location FROM (
             SELECT CASE WHEN LOWER(sc.scanned_code) = ANY($2::text[]) THEN LOWER(sc.scanned_code) ELSE LOWER(sc.normalized_code) END AS code,
                    sc.cell_no AS location, sc.scanned_at
               FROM inv_scans sc
               JOIN inv_sessions sess ON sess.id = sc.session_id
              WHERE sess.tenant_id = $1 AND sc.cell_no IS NOT NULL AND sc.cell_no <> ''
                AND (LOWER(sc.scanned_code) = ANY($2::text[]) OR LOWER(sc.normalized_code) = ANY($2::text[]))
           ) x ORDER BY code, scanned_at DESC`,
          [req.tenantId, codes.slice(0, 2000)])
        for (const row of locRes.rows) locations[row.code] = row.location
      }
      const locationOf = (row) => row.ubicacion_nota
        || locations[String(row.scanned_code || '').toLowerCase()]
        || locations[String(row.normalized_code || '').toLowerCase()]
        || null

      const validations = []
      const rejections = rejectionsRes.rows.map((r) => ({
        id: `rej-${r.id}`, code: r.scanned_code, reason: r.reason, at: r.scanned_at, tarima: r.tarima_ref, operator: r.operator_nombre,
      }))
      for (const row of eventsRes.rows) {
        if (row.scan_result === 'ok') {
          validations.push({
            id: row.id, code: row.scanned_code, quantity: Number(row.quantity), at: row.scanned_at,
            operator: row.operator_nombre, location: locationOf(row), tarima: row.tarima_ref,
          })
        } else {
          rejections.push({ id: `evt-${row.id}`, code: row.scanned_code, reason: row.scan_result, at: row.scanned_at, tarima: row.tarima_ref, operator: row.operator_nombre })
        }
      }
      rejections.sort((a, b) => new Date(b.at) - new Date(a.at))
      const rastreo = await loadRastreo(req, obc)
      res.json({ success: true, data: { validations, rejections, rastreo } })
    } catch (err) {
      console.error('GET despacho/surtido-validacion error:', err.message)
      res.status(500).json({ success: false, error: 'Error obteniendo los registros de Surtido' })
    }
  }
)

export default router
