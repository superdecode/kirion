import { readFolioScansPulse } from '../utils/folioScansPulse.js'
import { Router } from 'express'
import { normalizeScanCode } from '../../../shared/utils/codeNormalization.js'
import { authenticateToken, loadFullUser, auditLog } from '../../../shared/middleware/auth.js'
import { requireAnyPermission, requirePermission } from '../../../shared/middleware/permissions.js'
import { instantDateInTZ } from '../../../shared/utils/dateUtils.js'
import { lockDespachoWrites } from '../utils/despachoWriteLock.js'
import { checkModuleLimitForUpdate } from '../../middleware/usageGuard.js'
import { insertFolioWithNumero } from '../utils/folioNumero.js'
import {
  findOrderConflicts, ORDER_PROGRESS_BY_ID_SQL, UNASSIGNED_ORDER_NO, DESPACHO_LIMIT_FIELD, DESPACHO_MONTH_COUNT_SQL,
} from '../utils/folioOrders.js'
import { importFolioFilterClauses } from '../utils/folioImportFilters.js'

const router = Router()

// Sentinel outbound_order_no used to bucket boxes that are force-scanned in
// por_destino validation with no matching order/destination at all (as opposed
// to a known order number that just isn't in this folio yet, which gets its
// own fallback_manual row keyed by that real order number). Without a
// dispatch_folio_orders row to attach to, these scans have no folio_order_id
// and getFolioDetail drops them — they'd show up live during scanning but
// vanish from the folio detail/print once the folio is confirmed.
// (UNASSIGNED_ORDER_NO is shared with the importer: ../utils/folioOrders.js)

const requireDespachoValidar = (action) => requireAnyPermission([
  { modulePath: 'despacho.validar', action },
  { modulePath: 'despacho.folios', action },
  { modulePath: 'despacho.ordenes', action },
])

async function syncOrderProgressByOrderNo(req, folioId, orderNo) {
  if (!orderNo) return
  await req.tQuery(
    `WITH counts AS (
       SELECT COUNT(*)::int AS scanned
       FROM dispatch_order_scans
       WHERE tenant_id = $3 AND folio_id = $1 AND matched_order_no = $2 AND NOT es_sku
     )
     UPDATE dispatch_folio_orders o
     SET bultos = counts.scanned,
         estado = CASE
           WHEN o.estado IN ('entregado', 'devolucion') THEN o.estado
           WHEN COALESCE(o.bultos_esperados, 0) > 0 AND counts.scanned >= o.bultos_esperados THEN 'cargado'
           ELSE 'pendiente'
         END
     FROM counts
     WHERE o.folio_id = $1 AND o.outbound_order_no = $2 AND o.tenant_id = $3`,
    [folioId, orderNo, req.tenantId]
  )
}

async function syncOrderProgressById(req, folioOrderId) {
  if (!folioOrderId) return
  await req.tQuery(ORDER_PROGRESS_BY_ID_SQL, [folioOrderId, req.tenantId])
}

// findOrderConflicts (cancelled or already-in-another-folio orders) lives in ../utils/folioOrders.js

function conflictErrorMessage(conflicts) {
  const cancelled = conflicts.filter(c => c.reason === 'cancelled').map(c => c.outbound_order_no)
  const inFolio = conflicts.filter(c => c.reason === 'folio')
  const parts = []
  if (cancelled.length > 0) {
    parts.push(`Las órdenes ${cancelled.join(', ')} están canceladas y no pueden asignarse a un folio.`)
  }
  if (inFolio.length > 0) {
    const byFolio = inFolio.map(c => `${c.outbound_order_no} (folio ${c.folio_numero})`).join(', ')
    parts.push(`Las órdenes ${byFolio} ya están asignadas a otro folio activo o confirmado.`)
  }
  return parts.join(' ')
}

async function getFolioDetail(req, folioId) {
  // The scans query runs in the same transaction as the folio/orders reads: it used to
  // be a separate req.tQuery, i.e. an extra tenant transaction per call (hot after every scan).
  const [folioRes, ordersRes, scansRes] = await req.tTransaction(async (client) => {
    const [folio, orders] = await Promise.all([
    client.query(
      `SELECT f.*,
              c.nombre AS conductor_nombre, c.licencia AS conductor_licencia, c.telefono AS conductor_telefono,
              u.placa AS unidad_placa, u.tipo AS unidad_tipo,
              us.nombre_completo AS operador_nombre,
              COUNT(fo.id) AS total_ordenes
       FROM dispatch_folios f
       LEFT JOIN dispatch_conductores c ON c.id = f.conductor_id AND c.tenant_id = f.tenant_id
       LEFT JOIN dispatch_unidades u ON u.id = f.unidad_id AND u.tenant_id = f.tenant_id
       LEFT JOIN usuarios us ON us.id = f.operador_id AND us.tenant_id = f.tenant_id
       LEFT JOIN dispatch_folio_orders fo ON fo.folio_id = f.id AND fo.tenant_id = f.tenant_id
       WHERE f.id = $1 AND f.tenant_id = $2 AND f.deleted_at IS NULL
       GROUP BY f.id, c.nombre, c.licencia, c.telefono, u.placa, u.tipo, us.nombre_completo`,
      [folioId, req.tenantId]
    ),
    client.query(
      `SELECT o.*, COALESCE(ps.total_scanned, 0) AS surtido_validadas
       FROM dispatch_folio_orders o
       LEFT JOIN (
         SELECT tenant_id, outbound_order_no, COALESCE(SUM(total_scanned), 0) AS total_scanned
         FROM pick_sessions
         WHERE tenant_id = $2
           AND outbound_order_no IN (SELECT outbound_order_no FROM dispatch_folio_orders WHERE folio_id = $1 AND tenant_id = $2)
         GROUP BY tenant_id, outbound_order_no
       ) ps ON ps.outbound_order_no = o.outbound_order_no AND ps.tenant_id = o.tenant_id
       WHERE o.folio_id = $1 AND o.tenant_id = $2
       ORDER BY o.created_at ASC`,
      [folioId, req.tenantId]
    ),
    ])
    if (folio.rows.length === 0 || orders.rows.length === 0) return [folio, orders, { rows: [] }]
    const ids = orders.rows.map(o => o.id)
    const nos = orders.rows.map(o => o.outbound_order_no).filter(Boolean)
    const scans = await client.query(
      `SELECT s.*, u.nombre_completo AS validated_by_nombre
       FROM dispatch_order_scans s
       LEFT JOIN usuarios u ON u.id = s.validated_by
       WHERE s.tenant_id = $1
         AND (
           s.folio_order_id = ANY($2::uuid[])
           OR (s.folio_id = $3 AND s.matched_order_no = ANY($4::text[]))
         )
       ORDER BY s.created_at ASC`,
      [req.tenantId, ids, folioId, nos]
    )
    return [folio, orders, scans]
  })
  if (folioRes.rows.length === 0) return null

  const orderIdByNo = new Map(ordersRes.rows.map(o => [o.outbound_order_no, o.id]))
  const scansMap = {}
  for (const scan of scansRes.rows) {
    const orderId = scan.folio_order_id || orderIdByNo.get(scan.matched_order_no)
    if (!orderId) continue
    if (!scansMap[orderId]) scansMap[orderId] = []
    scansMap[orderId].push(scan)
  }

  const orders = ordersRes.rows.map(o => ({ ...o, scans: scansMap[o.id] || [] }))
  return { folio: folioRes.rows[0], orders }
}

// List folios (exclude soft-deleted)
router.get('/',
  authenticateToken, loadFullUser,
  requirePermission('despacho.folios', 'ver'),
  async (req, res) => {
    try {
      const { q = '', estado = '', fecha_inicio = '', fecha_fin = '' } = req.query
      const tz = req.fullUser?.zona_horaria || 'America/Mexico_City'
      const params = [req.tenantId]
      const where = ['f.tenant_id = $1', 'f.deleted_at IS NULL']

      if (estado) {
        params.push(estado)
        where.push(`f.estado = $${params.length}`)
      }
      if (fecha_inicio) {
        params.push(fecha_inicio)
        where.push(`${instantDateInTZ('f.created_at', tz)} >= $${params.length}`)
      }
      if (fecha_fin) {
        params.push(fecha_fin)
        where.push(`${instantDateInTZ('f.created_at', tz)} <= $${params.length}`)
      }
      // Unfiltered listing is polled by every open tab: bound it to recent folios
      // (plus any still-open one) so it does not scan the whole history each time.
      const imported = importFolioFilterClauses(req.query, params.length + (q.trim() ? 2 : 1))
      if (!fecha_inicio && !fecha_fin && !q.trim() && imported.clauses.length === 0) {
        where.push(`(f.created_at >= now() - interval '30 days' OR f.estado IN ('borrador','en_proceso'))`)
        // Imported folios get created_at = now(): leave the closed ones out of this default
        // window so a big import cannot push older open folios past the cap. They stay
        // reachable with imported=1 or referencia.
        where.push(`(f.import_batch_id IS NULL OR f.estado IN ('borrador','en_proceso'))`)
      }
      if (q.trim()) {
        params.push(`%${q.trim()}%`)
        where.push(`(f.folio_numero ILIKE $${params.length} OR c.nombre ILIKE $${params.length} OR u.placa ILIKE $${params.length})`)
      }
      // Imported folios: created_at is the import moment, so the 30 day window above
      // would hide them later; imported=1 / referencia lift it (LIMIT 500 still applies).
      where.push(...imported.clauses)
      params.push(...imported.params)

      const result = await req.tQuery(
        `SELECT f.*,
                c.nombre AS conductor_nombre,
                u.placa AS unidad_placa, u.tipo AS unidad_tipo,
                us.nombre_completo AS operador_nombre,
                COUNT(fo.id) AS total_ordenes,
                COALESCE(SUM(fo.bultos), 0) AS total_cajas,
                COALESCE(array_agg(DISTINCT fo.outbound_order_no) FILTER (WHERE fo.outbound_order_no IS NOT NULL), '{}') AS outbound_order_nos,
                COALESCE(array_agg(DISTINCT fo.destinatario) FILTER (WHERE fo.destinatario IS NOT NULL AND fo.destinatario <> ''), '{}') AS destinatarios,
                (
                  SELECT COALESCE(array_agg(DISTINCT dos.codigo_caja), '{}')
                  FROM dispatch_order_scans dos
                  WHERE dos.folio_id = f.id AND dos.tenant_id = f.tenant_id AND dos.codigo_caja IS NOT NULL
                ) AS box_codes
         FROM dispatch_folios f
         LEFT JOIN dispatch_conductores c ON c.id = f.conductor_id AND c.tenant_id = f.tenant_id
         LEFT JOIN dispatch_unidades u ON u.id = f.unidad_id AND u.tenant_id = f.tenant_id
         LEFT JOIN usuarios us ON us.id = f.operador_id AND us.tenant_id = f.tenant_id
         LEFT JOIN dispatch_folio_orders fo ON fo.folio_id = f.id AND fo.tenant_id = f.tenant_id
         WHERE ${where.join(' AND ')}
         GROUP BY f.id, c.nombre, u.placa, u.tipo, us.nombre_completo
         ORDER BY (f.estado IN ('borrador','en_proceso')) DESC, f.created_at DESC
         LIMIT 500`,
        params
      )
      res.json({ folios: result.rows })
    } catch (error) {
      console.error('List folios error:', error.message, error.code, error.detail)
      res.status(500).json({ error: 'Error obteniendo folios' })
    }
  }
)

// Dispatch status for outbound orders
router.get('/ordenes-dispatch',
  authenticateToken, loadFullUser,
  // Also reachable with despacho.validar/folios: the folio creation modal needs it
  // to hide cancelled and already-validated orders.
  requireDespachoValidar('ver'),
  async (req, res) => {
    try {
      // scanned_total / expected_total aggregate every non-cancelled folio the order
      // appears in, so a second folio for the same destination only offers what is
      // still pending. Box codes are deliberately NOT joined here: this endpoint
      // polls every 30s and dispatch_order_scans is large — re-scanning a box that
      // already went out is blocked at scan time (DUPLICATE_ORDER_BOX) instead.
      const result = await req.tQuery(
        `WITH activos AS (
           SELECT id FROM dispatch_folios
           WHERE tenant_id = $1
             AND estado IN ('borrador','en_proceso','cerrado')
             AND deleted_at IS NULL
         ),
         totales AS (
           SELECT fo2.outbound_order_no,
                  COALESCE(SUM(fo2.bultos), 0)        AS scanned_total,
                  MAX(fo2.bultos_esperados)           AS expected_total
           FROM dispatch_folio_orders fo2
           JOIN activos a ON a.id = fo2.folio_id
           WHERE fo2.tenant_id = $1
           GROUP BY fo2.outbound_order_no
         )
         SELECT DISTINCT ON (fo.outbound_order_no)
                fo.outbound_order_no, fo.estado AS order_estado, fo.folio_id,
                fo.notas, f.folio_numero, f.estado AS folio_estado,
                COALESCE(t.scanned_total, 0) AS scanned_total,
                t.expected_total
         FROM dispatch_folio_orders fo
         LEFT JOIN dispatch_folios f ON f.id = fo.folio_id
         LEFT JOIN totales t ON t.outbound_order_no = fo.outbound_order_no
         WHERE fo.tenant_id = $1
           AND (
             (fo.folio_id IS NULL AND fo.estado = 'devolucion')
             OR (f.estado IN ('borrador','en_proceso','cerrado') AND f.deleted_at IS NULL)
           )
         ORDER BY fo.outbound_order_no,
                  CASE WHEN fo.folio_id IS NOT NULL THEN 1 ELSE 2 END,
                  fo.created_at DESC`,
        [req.tenantId]
      )
      res.json({ dispatch: result.rows })
    } catch (error) {
      console.error('Ordenes dispatch status error:', error)
      res.status(500).json({ error: 'Error obteniendo estado de despacho' })
    }
  }
)

// Mark an outbound order as cancelled/not shipped in dispatch tracking.
router.post('/ordenes/cancelar',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const {
        outbound_order_no,
        destinatario = null,
        bultos_esperados = null,
        outbound_date = null,
        nota = '',
      } = req.body

      const orderNo = String(outbound_order_no || '').trim()
      const cleanNota = String(nota || '').trim()

      if (!orderNo) return res.status(400).json({ error: 'outbound_order_no es requerido' })
      if (!cleanNota) return res.status(400).json({ error: 'La nota de cancelación es requerida' })

      const result = await req.tTransaction(async (client) => {
        await lockDespachoWrites(client, req.tenantId)
        const existingRes = await client.query(
          `SELECT fo.id, fo.folio_id, f.folio_numero, f.estado AS folio_estado
           FROM dispatch_folio_orders fo
           LEFT JOIN dispatch_folios f ON f.id = fo.folio_id
           WHERE fo.tenant_id = $1
             AND fo.outbound_order_no = $2
             AND (
               fo.folio_id IS NULL
               OR (f.estado != 'cancelado' AND f.deleted_at IS NULL)
             )
           ORDER BY
             CASE f.estado
               WHEN 'en_proceso' THEN 1
               WHEN 'borrador' THEN 2
               WHEN 'cerrado' THEN 3
               ELSE 4
             END,
             fo.created_at DESC
           LIMIT 1
           FOR UPDATE OF fo`,
          [req.tenantId, orderNo]
        )

        if (existingRes.rows.length > 0) {
          const existing = existingRes.rows[0]
          const orderUpdate = await client.query(
            `UPDATE dispatch_folio_orders
             SET estado = 'devolucion',
                 folio_id = NULL,
                 bultos = 0,
                 notas = $1,
                 destinatario = COALESCE($2, destinatario),
                 bultos_esperados = COALESCE($3, bultos_esperados),
                 outbound_date = COALESCE($4, outbound_date)
             WHERE id = $5 AND tenant_id = $6
             RETURNING *`,
            [cleanNota, destinatario || null, bultos_esperados, outbound_date || null, existing.id, req.tenantId]
          )
          if (existing.folio_id) {
            await client.query(
              `DELETE FROM dispatch_order_scans
               WHERE tenant_id = $1
                 AND (
                   folio_order_id = $2
                   OR (folio_id = $3 AND matched_order_no = $4)
                 )`,
              [req.tenantId, existing.id, existing.folio_id, orderNo]
            )
            await client.query(
              `UPDATE dispatch_folios SET updated_at = now()
               WHERE id = $1 AND tenant_id = $2`,
              [existing.folio_id, req.tenantId]
            )
          }
          return {
            folio: null,
            order: orderUpdate.rows[0],
            created_folio: false,
          }
        }

        const orderInsert = await client.query(
          `INSERT INTO dispatch_folio_orders
             (tenant_id, folio_id, outbound_order_no, destinatario, bultos, bultos_esperados, notas, outbound_date, estado)
           VALUES ($1,NULL,$2,$3,0,$4,$5,$6,'devolucion')
           RETURNING *`,
          [req.tenantId, orderNo, destinatario || null, bultos_esperados, cleanNota, outbound_date || null]
        )

        return { folio: null, order: orderInsert.rows[0], created_folio: false }
      })

      auditLog(req, 'DESPACHO_ORDER_CANCEL', 'dispatch_folio_order', result.order.id, {
        outbound_order_no: orderNo,
        folio_id: null,
        folio_numero: null,
        created_folio: false,
      })

      res.json(result)
    } catch (error) {
      console.error('Cancel dispatch order error:', error)
      res.status(500).json({ error: 'Error cancelando orden de despacho' })
    }
  }
)

// Create folio
router.post('/',
  authenticateToken, loadFullUser,
  requireDespachoValidar('crear'),
  async (req, res) => {
    try {
      const { conductor_id = null, unidad_id = null, notas = '', tipo = 'por_orden', destino = null, orders = [], validar_etiquetado = true } = req.body
      const fecha_salida = req.body.fecha_salida === '' ? null : (req.body.fecha_salida ?? null)
      if (!conductor_id || !unidad_id || !fecha_salida) {
        return res.status(400).json({ error: 'Conductor, unidad y fecha de salida son obligatorios para crear el folio' })
      }
      const tz = req.fullUser?.zona_horaria || 'America/Mexico_City'
      const result = await req.tTransaction(async (client) => {
        await lockDespachoWrites(client, req.tenantId)
        const usage = await checkModuleLimitForUpdate(client, req.tenantId, DESPACHO_LIMIT_FIELD, DESPACHO_MONTH_COUNT_SQL)
        if (usage.limited) return { usage }
        // The number is computed and inserted inside the transaction under a SAVEPOINT
        // retry, so a concurrent capture or import taking the same number (23505) cannot
        // abort it.
        const folio = await insertFolioWithNumero(client, {
          tenantId: req.tenantId,
          tz,
          sql: `INSERT INTO dispatch_folios (folio_numero, tenant_id, conductor_id, unidad_id, operador_id, fecha_salida, notas, tipo, destino, validar_etiquetado)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           RETURNING *`,
          values: [req.tenantId, conductor_id, unidad_id, req.user.id, fecha_salida, notas || null, tipo, destino || null, validar_etiquetado !== false],
        })

        const normalizedOrders = Array.isArray(orders)
          ? orders
              .map((order) => ({
                outbound_order_no: String(order?.outbound_order_no || '').trim(),
                destinatario: order?.destinatario || null,
                bultos: Number.isFinite(Number(order?.bultos)) ? Number(order.bultos) : 0,
                bultos_esperados: order?.bultos_esperados ?? null,
                notas: typeof order?.notas === 'string'
                  ? order.notas
                  : order?.notas
                    ? JSON.stringify(order.notas)
                    : null,
                outbound_date: order?.outbound_date || null,
              }))
              .filter(order => order.outbound_order_no)
          : []

        if (normalizedOrders.length > 0) {
          const orderNos = [...new Set(normalizedOrders.map(order => order.outbound_order_no))]
          const conflicts = await findOrderConflicts(client.query.bind(client), req.tenantId, orderNos, folio.id)
          if (conflicts.length > 0) {
            const error = new Error(conflictErrorMessage(conflicts))
            error.status = 409
            error.code = 'ORDER_ALREADY_IN_ACTIVE_FOLIO'
            error.folio_numero = conflicts.find(c => c.folio_numero)?.folio_numero || null
            error.codes = conflicts.map(row => row.outbound_order_no)
            throw error
          }

          for (const order of normalizedOrders) {
            await client.query(
              `INSERT INTO dispatch_folio_orders
                 (tenant_id, folio_id, outbound_order_no, destinatario, bultos, bultos_esperados, notas, outbound_date)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
               ON CONFLICT (tenant_id, folio_id, outbound_order_no) DO NOTHING`,
              [req.tenantId, folio.id, order.outbound_order_no, order.destinatario, order.bultos, order.bultos_esperados, order.notas, order.outbound_date]
            )
          }
        }

        await client.query(
          `UPDATE dispatch_folios SET estado = CASE WHEN $3::int > 0 THEN 'en_proceso' ELSE estado END, updated_at = now()
           WHERE id = $1 AND tenant_id = $2`,
          [folio.id, req.tenantId, normalizedOrders.length]
        )

        return { folio, orders_added: normalizedOrders.length }
      })
      if (result.usage) {
        return res.status(402).json({
          error: 'Límite mensual del plan alcanzado para Despacho.',
          code: 'PLAN_LIMIT_REACHED',
          used: result.usage.used,
          limit: result.usage.limit,
        })
      }
      auditLog(req, 'DESPACHO_FOLIO_CREATE', 'dispatch_folio', result.folio.id, { folio_numero: result.folio.folio_numero, tipo, orders_added: result.orders_added })
      res.status(201).json({ folio: result.folio, orders_added: result.orders_added })
    } catch (error) {
      if (error.status === 409) {
        return res.status(409).json({
          error: error.message,
          code: error.code || 'ORDER_ALREADY_IN_ACTIVE_FOLIO',
          folio_numero: error.folio_numero || null,
          codes: error.codes || [],
        })
      }
      console.error('Create folio error:', error)
      res.status(500).json({ error: 'Error creando folio' })
    }
  }
)

// Get folio detail
router.get('/:id',
  authenticateToken, loadFullUser,
  requireDespachoValidar('ver'),
  async (req, res) => {
    try {
      const detail = await getFolioDetail(req, req.params.id)
      if (!detail) return res.status(404).json({ error: 'Folio no encontrado' })
      res.json(detail)
    } catch (error) {
      console.error('Get folio detail error:', error)
      res.status(500).json({ error: 'Error obteniendo folio' })
    }
  }
)

// GET /:id/logs — general (non per-caja) audit trail for one folio: create/edit/cerrar/
// reabrir/cancelar/order-attach events, plus a computed validation-start/end entry per
// operator who scanned boxes for this folio (from dispatch_order_scans, not a discrete
// log write — box-level detail already has its own trace via GET /:id/scans).
router.get('/:id/logs',
  authenticateToken, loadFullUser,
  requireDespachoValidar('ver'),
  async (req, res) => {
    try {
      const folioId = req.params.id
      const [eventsRes, periodsRes] = await req.tTransaction((client) => Promise.all([
        client.query(
          `SELECT al.id, al.action, al.details, al.created_at AS at,
                  al.user_id, al.user_email, u.nombre_completo AS actor_name
           FROM audit_log al
           LEFT JOIN usuarios u ON u.id = al.user_id
           WHERE al.tenant_id = $1
             AND (
               (al.entity_type = 'dispatch_folio' AND al.entity_id = $2)
               OR (al.action = 'DESPACHO_DESTINO_ORDER_REMOVE' AND al.details->>'folio_id' = $2)
             )
           ORDER BY al.created_at DESC`,
          [req.tenantId, folioId]
        ),
        client.query(
          `SELECT dos.validated_by AS operator_id, u.nombre_completo AS operator_name,
                  MIN(dos.validated_at) AS started_at, MAX(dos.validated_at) AS ended_at,
                  COUNT(*) AS scan_count
           FROM dispatch_order_scans dos
           LEFT JOIN usuarios u ON u.id = dos.validated_by
           WHERE dos.tenant_id = $1 AND dos.folio_id = $2
           GROUP BY dos.validated_by, u.nombre_completo
           ORDER BY started_at ASC`,
          [req.tenantId, folioId]
        ),
      ]))

      const events = eventsRes.rows.map(row => ({
        type: 'event',
        action: row.action,
        actor_name: row.actor_name || row.user_email || null,
        at: row.at,
        details: row.details || {},
      }))
      const periods = periodsRes.rows.map(row => ({
        type: 'validation_period',
        actor_name: row.operator_name || null,
        started_at: row.started_at,
        ended_at: row.ended_at,
        scan_count: parseInt(row.scan_count, 10),
        at: row.started_at,
      }))

      const timeline = [...events, ...periods].sort((a, b) => new Date(b.at) - new Date(a.at))
      res.json({ data: timeline })
    } catch (error) {
      console.error('Get folio logs error:', error)
      res.status(500).json({ error: 'Error obteniendo bitácora del folio' })
    }
  }
)

// Update folio metadata (allowed for borrador, en_proceso, cerrado — not cancelado)
// Also handles validar_por_tarimas toggle (only for active folios)
router.put('/:id',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const folioRes = await req.tQuery(
        `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.tenantId]
      )
      if (folioRes.rows.length === 0) return res.status(404).json({ error: 'Folio no encontrado' })
      const { estado } = folioRes.rows[0]
      if (estado === 'cancelado') return res.status(409).json({ error: 'No se puede editar un folio cancelado' })

      const setClauses = ['updated_at = now()']
      const params = []

      if ('conductor_id' in req.body) {
        params.push(req.body.conductor_id || null)
        setClauses.push(`conductor_id = $${params.length}`)
      }
      if ('unidad_id' in req.body) {
        params.push(req.body.unidad_id || null)
        setClauses.push(`unidad_id = $${params.length}`)
      }
      if ('notas' in req.body) {
        params.push(req.body.notas || null)
        setClauses.push(`notas = $${params.length}`)
      }
      if ('fecha_salida' in req.body) {
        params.push(req.body.fecha_salida === '' ? null : (req.body.fecha_salida ?? null))
        setClauses.push(`fecha_salida = $${params.length}`)
      }
      // validar_por_tarimas only for active folios
      if ('validar_por_tarimas' in req.body && ['borrador', 'en_proceso'].includes(estado)) {
        params.push(req.body.validar_por_tarimas ?? false)
        setClauses.push(`validar_por_tarimas = $${params.length}`)
      }
      // validar_etiquetado only for active folios (same rationale as validar_por_tarimas)
      if ('validar_etiquetado' in req.body && ['borrador', 'en_proceso'].includes(estado)) {
        params.push(req.body.validar_etiquetado ?? true)
        setClauses.push(`validar_etiquetado = $${params.length}`)
      }

      params.push(req.params.id, req.tenantId)
      const result = await req.tQuery(
        `UPDATE dispatch_folios SET ${setClauses.join(', ')}
         WHERE id = $${params.length - 1} AND tenant_id = $${params.length} AND deleted_at IS NULL
         RETURNING *`,
        params
      )
      if (result.rows.length === 0) return res.status(404).json({ error: 'Folio no encontrado' })
      const editedFields = ['conductor_id', 'unidad_id', 'notas', 'fecha_salida', 'validar_por_tarimas', 'validar_etiquetado']
        .filter(field => field in req.body)
      if (editedFields.length > 0) {
        auditLog(req, 'DESPACHO_FOLIO_EDIT', 'dispatch_folio', req.params.id, {
          folio_numero: result.rows[0].folio_numero,
          fields: editedFields,
        })
      }
      res.json({ folio: result.rows[0] })
    } catch (error) {
      console.error('Update folio error:', error)
      res.status(500).json({ error: 'Error actualizando folio' })
    }
  }
)

// Bulk-add orders to folio (for por_destino: insert all destino orders at once)
router.post('/:id/orders/bulk',
  authenticateToken, loadFullUser,
  requireDespachoValidar('crear'),
  async (req, res) => {
    try {
      const { orders } = req.body
      if (!Array.isArray(orders) || orders.length === 0) {
        return res.status(400).json({ error: 'orders array requerido' })
      }
      const outcome = await req.tTransaction(async (client) => {
        await lockDespachoWrites(client, req.tenantId)
        const run = (sql, params) => client.query(sql, params)
        const folioRes = await run(
          `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL FOR UPDATE`,
          [req.params.id, req.tenantId]
        )
        if (folioRes.rows.length === 0) return { status: 404, body: { error: 'Folio no encontrado' } }
        if (!['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
          return { status: 409, body: { error: 'El folio no acepta más órdenes' } }
        }

        // Cancelled orders, or orders already sitting in another active/confirmed folio,
        // must be discarded from a por_destino bulk add instead of silently duplicated.
        const candidateNos = [...new Set(orders.map(o => o.outbound_order_no).filter(Boolean))]
        const conflicts = await findOrderConflicts(run, req.tenantId, candidateNos, req.params.id)
        const blockedNos = new Set(conflicts.map(c => c.outbound_order_no))
        const acceptedOrders = orders.filter(o => o.outbound_order_no && !blockedNos.has(o.outbound_order_no))

        // Insert accepted orders — skip in-folio duplicates silently
        for (const o of acceptedOrders) {
          const notes = typeof o.notas === 'string'
            ? o.notas
            : o.notas
              ? JSON.stringify(o.notas)
              : null
          await run(
            `INSERT INTO dispatch_folio_orders
               (tenant_id, folio_id, outbound_order_no, destinatario, bultos, bultos_esperados, notas, outbound_date)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (tenant_id, folio_id, outbound_order_no) DO NOTHING`,
            [req.tenantId, req.params.id, o.outbound_order_no,
             o.destinatario || null, o.bultos || 0, o.bultos_esperados || null, notes, o.outbound_date || null]
          )
        }
        await run(
          `UPDATE dispatch_folios SET estado = 'en_proceso', updated_at = now()
           WHERE id = $1 AND tenant_id = $2 AND estado = 'borrador'`,
          [req.params.id, req.tenantId]
        )
        return { acceptedOrders, conflicts }
      })
      if (outcome.status) return res.status(outcome.status).json(outcome.body)
      const { acceptedOrders, conflicts } = outcome
      const detail = await getFolioDetail(req, req.params.id)
      auditLog(req, 'DESPACHO_FOLIO_ORDER_ADD', 'dispatch_folio', req.params.id, {
        bulk: true,
        orders_added: acceptedOrders.length,
        orders_skipped: conflicts.map(c => ({ outbound_order_no: c.outbound_order_no, reason: c.reason })),
      })
      res.status(201).json({
        ...detail,
        orders_added: acceptedOrders.length,
        orders_skipped: conflicts.map(c => c.outbound_order_no),
      })
    } catch (error) {
      console.error('Bulk add orders error:', error)
      res.status(500).json({ error: 'Error agregando órdenes al folio' })
    }
  }
)

// Get all scans for a folio (for por_destino detail view)
router.get('/:id/scans',
  authenticateToken, loadFullUser,
  requireDespachoValidar('ver'),
  async (req, res) => {
    try {
      const result = await req.tQuery(
        `SELECT s.*, u.nombre_completo AS validated_by_nombre
         FROM dispatch_order_scans s
         LEFT JOIN usuarios u ON u.id = s.validated_by
         WHERE s.tenant_id = $1 AND s.folio_id = $2
         ORDER BY s.validated_at ASC`,
        [req.tenantId, req.params.id]
      )
      res.json({ scans: result.rows })
    } catch (error) {
      console.error('Get folio scans error:', error)
      res.status(500).json({ error: 'Error obteniendo escaneos' })
    }
  }
)

// GET /:id/scans/pulse — count + digest of the scans made by OTHER operators on this folio,
// so ValidarPorDestino downloads the full scan list only when it changed.
router.get('/:id/scans/pulse',
  authenticateToken, loadFullUser,
  requireDespachoValidar('ver'),
  async (req, res) => {
    try {
      const pulse = await readFolioScansPulse(req.tQuery, {
        tenantId: req.tenantId,
        folioId: req.params.id,
        userId: req.user.id,
      })
      res.set('Cache-Control', 'no-store').json(pulse)
    } catch (error) {
      console.error('Folio scans pulse error:', error.message)
      res.status(500).json({ error: 'Error consultando cambios del folio' })
    }
  }
)

// Add folio-level scan (for por_destino — box matched to order client-side)
router.post('/:id/scans',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const { codigo_caja, tarima_ref = null, matched_order_no = null, codigo_caja_previo = null, reetiquetado = false, es_sku = false } = req.body
      if (!codigo_caja?.trim()) return res.status(400).json({ error: 'codigo_caja requerido' })

      const folioRes = await req.tQuery(
        `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.tenantId]
      )
      if (!folioRes.rows.length || !['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
        return res.status(409).json({ error: 'Folio no editable' })
      }

      const tz = req.fullUser?.zona_horaria || 'America/Mexico_City'
      const codigoCaja = normalizeScanCode(codigo_caja)
      if (!codigoCaja) return res.status(400).json({ error: 'codigo_caja inválido' })
      const normalizedOrderNo = matched_order_no ? String(matched_order_no).trim() : null
      // Normalized the same way as codigo_caja itself — otherwise a relabel/SKU
      // cascade pair can fail to cross-reference by exact string match even though
      // both originated from the same scanned code.
      const codigoCajaPrevio = codigo_caja_previo ? normalizeScanCode(codigo_caja_previo) : null

      const scan = await req.tTransaction(async (client) => {
        // es_sku rows hold the scanned SKU value in codigo_caja (legacy cascade /
        // offline fallback — see PATCH .../scans/:scanId/sku for the normal path),
        // not a physical box code. The same SKU legitimately repeats across
        // different orders in one folio, so its dedup is scoped to the order it
        // belongs to instead of the whole-folio box-code check below.
        if (es_sku) {
          const skuDedupeRes = await client.query(
            `SELECT id FROM dispatch_order_scans
             WHERE tenant_id = $1 AND folio_id = $2 AND codigo_caja = $3
               AND es_sku AND matched_order_no IS NOT DISTINCT FROM $4`,
            [req.tenantId, req.params.id, codigoCaja, normalizedOrderNo]
          )
          if (skuDedupeRes.rows.length > 0) {
            const error = new Error('Código ya escaneado en esta orden')
            error.status = 409
            error.code = 'DUPLICATE_IN_ORDER'
            throw error
          }
        } else {
          const folioDedupeRes = await client.query(
            `SELECT id FROM dispatch_order_scans
             WHERE tenant_id = $1 AND folio_id = $2 AND codigo_caja = $3 AND NOT es_sku`,
            [req.tenantId, req.params.id, codigoCaja]
          )
          if (folioDedupeRes.rows.length > 0) {
            const error = new Error('Código ya escaneado en este folio')
            error.status = 409
            error.code = 'DUPLICATE_IN_FOLIO'
            throw error
          }
        }

        // A cancelled order is never valid for dispatch, even when the box isn't
        // duplicated anywhere. Splitting a still-active order across folios stays
        // allowed (see totales/CTE comment above) — only the cancelled state blocks.
        if (normalizedOrderNo) {
          const cancelledRes = await client.query(
            `SELECT 1 FROM dispatch_folio_orders
             WHERE tenant_id = $1 AND outbound_order_no = $2 AND estado = 'devolucion'
             LIMIT 1`,
            [req.tenantId, normalizedOrderNo]
          )
          if (cancelledRes.rows.length > 0) {
            const error = new Error(`La orden ${normalizedOrderNo} está cancelada y no puede escanearse`)
            error.status = 409
            error.code = 'ORDER_CANCELLED'
            throw error
          }
        }

        const crossFolioRes = es_sku ? { rows: [] } : await client.query(
          `SELECT f.folio_numero FROM dispatch_order_scans s
           JOIN dispatch_folios f ON f.id = s.folio_id
           WHERE s.tenant_id = $1 AND s.codigo_caja = $2
             AND s.folio_id != $3
             AND NOT s.es_sku
             AND f.estado != 'cancelado'
             AND f.deleted_at IS NULL
             AND date_trunc('day', s.validated_at AT TIME ZONE $4) =
                 date_trunc('day', now() AT TIME ZONE $4)
           LIMIT 1`,
          [req.tenantId, codigoCaja, req.params.id, tz]
        )
        if (crossFolioRes.rows.length > 0) {
          const error = new Error(`Caja ya escaneada hoy en folio ${crossFolioRes.rows[0].folio_numero}`)
          error.status = 409
          error.code = 'DUPLICATE_CROSS_FOLIO'
          error.folio_numero = crossFolioRes.rows[0].folio_numero
          throw error
        }

        // The check above is scoped to the day so an unrelated code can be reused
        // later. For the SAME outbound order the box is never valid twice: a second
        // folio for the destination must only accept what is still pending.
        if (normalizedOrderNo) {
          const sameOrderRes = await client.query(
            `SELECT f.folio_numero
             FROM dispatch_order_scans s
             LEFT JOIN dispatch_folio_orders fo ON fo.id = s.folio_order_id
             JOIN dispatch_folios f ON f.id = COALESCE(s.folio_id, fo.folio_id)
             WHERE s.tenant_id = $1
               AND s.codigo_caja = $2
               AND f.id != $3
               AND NOT s.es_sku
               AND f.estado != 'cancelado'
               AND f.deleted_at IS NULL
               AND COALESCE(s.matched_order_no, fo.outbound_order_no) = $4
             LIMIT 1`,
            [req.tenantId, codigoCaja, req.params.id, normalizedOrderNo]
          )
          if (sameOrderRes.rows.length > 0) {
            const error = new Error(`Caja ya validada para esta orden en folio ${sameOrderRes.rows[0].folio_numero}`)
            error.status = 409
            error.code = 'DUPLICATE_ORDER_BOX'
            error.folio_numero = sameOrderRes.rows[0].folio_numero
            throw error
          }
        }

        let ensuredOrderId = null
        if (normalizedOrderNo) {
          const orderRes = await client.query(
            `SELECT id FROM dispatch_folio_orders
             WHERE tenant_id = $1 AND folio_id = $2 AND outbound_order_no = $3
             FOR UPDATE`,
            [req.tenantId, req.params.id, normalizedOrderNo]
          )
          if (orderRes.rows.length > 0) {
            ensuredOrderId = orderRes.rows[0].id
          } else {
            const insertedOrder = await client.query(
              `INSERT INTO dispatch_folio_orders
                 (tenant_id, folio_id, outbound_order_no, destinatario, bultos, bultos_esperados, notas, outbound_date, estado)
               VALUES ($1,$2,$3,NULL,0,NULL,$4,NULL,'pendiente')
               ON CONFLICT (tenant_id, folio_id, outbound_order_no) DO UPDATE SET outbound_order_no = EXCLUDED.outbound_order_no
               RETURNING id`,
              [req.tenantId, req.params.id, normalizedOrderNo, JSON.stringify({ fallback_manual: true })]
            )
            ensuredOrderId = insertedOrder.rows[0]?.id || null
          }
        } else {
          // No order/destination match at all: force-add still must be kept,
          // so it goes into the shared "sin orden" bucket for this folio with
          // only the basic scan info — no system order data to fill in.
          const unassignedRes = await client.query(
            `SELECT id FROM dispatch_folio_orders
             WHERE tenant_id = $1 AND folio_id = $2 AND outbound_order_no = $3
             FOR UPDATE`,
            [req.tenantId, req.params.id, UNASSIGNED_ORDER_NO]
          )
          if (unassignedRes.rows.length > 0) {
            ensuredOrderId = unassignedRes.rows[0].id
          } else {
            const insertedUnassigned = await client.query(
              `INSERT INTO dispatch_folio_orders
                 (tenant_id, folio_id, outbound_order_no, destinatario, bultos, bultos_esperados, notas, outbound_date, estado)
               VALUES ($1,$2,$3,NULL,0,NULL,$4,NULL,'pendiente')
               ON CONFLICT (tenant_id, folio_id, outbound_order_no) DO UPDATE SET outbound_order_no = EXCLUDED.outbound_order_no
               RETURNING id`,
              [req.tenantId, req.params.id, UNASSIGNED_ORDER_NO, JSON.stringify({ forced_no_order: true })]
            )
            ensuredOrderId = insertedUnassigned.rows[0]?.id || null
          }
        }

        const insertRes = await client.query(
          `INSERT INTO dispatch_order_scans
             (tenant_id, folio_id, folio_order_id, codigo_caja, tarima_ref, matched_order_no, validated_by, codigo_caja_previo, reetiquetado, es_sku)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           RETURNING id`,
          [req.tenantId, req.params.id, ensuredOrderId, codigoCaja, tarima_ref || null, normalizedOrderNo || null, req.user.id, codigoCajaPrevio, reetiquetado === true, es_sku === true]
        )

        if (normalizedOrderNo) {
          await client.query(
            `WITH counts AS (
               SELECT COUNT(*)::int AS scanned
               FROM dispatch_order_scans
               WHERE tenant_id = $3 AND folio_id = $1 AND matched_order_no = $2 AND NOT es_sku
             )
             UPDATE dispatch_folio_orders o
             SET bultos = counts.scanned,
                 estado = CASE
                   WHEN o.estado IN ('entregado', 'devolucion') THEN o.estado
                   WHEN COALESCE(o.bultos_esperados, 0) > 0 AND counts.scanned >= o.bultos_esperados THEN 'cargado'
                   ELSE 'pendiente'
                 END
             FROM counts
             WHERE o.folio_id = $1 AND o.outbound_order_no = $2 AND o.tenant_id = $3`,
            [req.params.id, normalizedOrderNo, req.tenantId]
          )
        }
        if (ensuredOrderId) {
          await client.query(
            `WITH target AS (
               SELECT id, folio_id, outbound_order_no
               FROM dispatch_folio_orders
               WHERE id = $1 AND tenant_id = $2
             ),
             counts AS (
               SELECT COUNT(*)::int AS scanned
               FROM dispatch_order_scans s
               JOIN target t ON true
               WHERE s.tenant_id = $2
                 AND NOT s.es_sku
                 AND (
                   s.folio_order_id = t.id
                   OR (
                     s.folio_id = t.folio_id
                     AND s.matched_order_no = t.outbound_order_no
                   )
                 )
             )
             UPDATE dispatch_folio_orders o
             SET bultos = counts.scanned,
                 estado = CASE
                   WHEN o.estado IN ('entregado', 'devolucion') THEN o.estado
                   WHEN COALESCE(o.bultos_esperados, 0) > 0 AND counts.scanned >= o.bultos_esperados THEN 'cargado'
                   ELSE 'pendiente'
                 END
             FROM counts
             WHERE o.id = $1 AND o.tenant_id = $2`,
            [ensuredOrderId, req.tenantId]
          )
        }

        await client.query(
          `UPDATE dispatch_folios SET estado = 'en_proceso', updated_at = now()
           WHERE id = $1 AND tenant_id = $2 AND estado = 'borrador'`,
          [req.params.id, req.tenantId]
        )

        const scanRes = await client.query(
          `SELECT s.*, u.nombre_completo AS validated_by_nombre
           FROM dispatch_order_scans s
           LEFT JOIN usuarios u ON u.id = s.validated_by
           WHERE s.tenant_id = $1 AND s.id = $2`,
          [req.tenantId, insertRes.rows[0].id]
        )
        return scanRes.rows[0] || null
      })

      res.json({ scan })
    } catch (error) {
      if (error.status === 409) {
        return res.status(409).json({
          error: error.message,
          code: error.code,
          folio_numero: error.folio_numero || undefined,
        })
      }
      if (error.code === '23505') {
        return res.status(409).json({ error: 'Código ya escaneado en este folio', code: 'DUPLICATE_IN_FOLIO' })
      }
      console.error('Add folio scan error:', error)
      res.status(500).json({ error: 'Error registrando escaneo' })
    }
  }
)

// Delete a specific scan (por_destino — by scan id)
router.delete('/:id/scans/:scanId',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const folioRes = await req.tQuery(
        `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.tenantId]
      )
      if (!folioRes.rows.length || !['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
        return res.status(409).json({ error: 'Folio no editable' })
      }
      const delRes = await req.tQuery(
        `DELETE FROM dispatch_order_scans
         WHERE id = $1 AND folio_id = $2 AND tenant_id = $3
         RETURNING matched_order_no, folio_order_id`,
        [req.params.scanId, req.params.id, req.tenantId]
      )
      if (delRes.rows.length === 0) return res.status(404).json({ error: 'Escaneo no encontrado' })

      const matchedOrderNo = delRes.rows[0].matched_order_no
      const folioOrderId = delRes.rows[0].folio_order_id
      if (matchedOrderNo) {
        await syncOrderProgressByOrderNo(req, req.params.id, matchedOrderNo)
      }
      if (folioOrderId) {
        await syncOrderProgressById(req, folioOrderId)
      }
      const scansRes = await req.tQuery(
        `SELECT s.*, u.nombre_completo AS validated_by_nombre
         FROM dispatch_order_scans s
         LEFT JOIN usuarios u ON u.id = s.validated_by
         WHERE s.tenant_id = $1 AND s.folio_id = $2
         ORDER BY s.validated_at ASC`,
        [req.tenantId, req.params.id]
      )
      res.json({ scans: scansRes.rows })
    } catch (error) {
      console.error('Delete folio scan error:', error)
      res.status(500).json({ error: 'Error eliminando escaneo' })
    }
  }
)

// Move a specific scan to another tarima (por_destino — by scan id)
router.patch('/:id/scans/:scanId/tarima',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const { tarima_ref = null } = req.body
      const cleanTarimaRef = String(tarima_ref || '').trim() || null

      const folioRes = await req.tQuery(
        `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.tenantId]
      )
      if (!folioRes.rows.length || !['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
        return res.status(409).json({ error: 'Folio no editable' })
      }

      const updateRes = await req.tQuery(
        `UPDATE dispatch_order_scans
         SET tarima_ref = $1
         WHERE id = $2 AND folio_id = $3 AND tenant_id = $4
         RETURNING id`,
        [cleanTarimaRef, req.params.scanId, req.params.id, req.tenantId]
      )
      if (updateRes.rows.length === 0) return res.status(404).json({ error: 'Escaneo no encontrado' })

      const scansRes = await req.tQuery(
        `SELECT s.*, u.nombre_completo AS validated_by_nombre
         FROM dispatch_order_scans s
         LEFT JOIN usuarios u ON u.id = s.validated_by
         WHERE s.tenant_id = $1 AND s.folio_id = $2
         ORDER BY s.validated_at ASC`,
        [req.tenantId, req.params.id]
      )
      res.json({ scans: scansRes.rows })
    } catch (error) {
      console.error('Move folio scan tarima error:', error)
      res.status(500).json({ error: 'Error moviendo escaneo de tarima' })
    }
  }
)

// Set the internal product SKU on a box's own scan record (por_destino). The SKU
// lives on the same row as the box scan — never a separate record — so it never
// affects duplicate detection or box counts.
router.patch('/:id/scans/:scanId/sku',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const skuValor = String(req.body?.sku_valor || '').trim()
      if (!skuValor) return res.status(400).json({ error: 'sku_valor requerido' })

      const folioRes = await req.tQuery(
        `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.tenantId]
      )
      if (!folioRes.rows.length || !['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
        return res.status(409).json({ error: 'Folio no editable' })
      }

      const updateRes = await req.tQuery(
        `UPDATE dispatch_order_scans
         SET sku_valor = $1
         WHERE id = $2 AND folio_id = $3 AND tenant_id = $4
         RETURNING id`,
        [skuValor, req.params.scanId, req.params.id, req.tenantId]
      )
      if (updateRes.rows.length === 0) return res.status(404).json({ error: 'Escaneo no encontrado' })

      const scansRes = await req.tQuery(
        `SELECT s.*, u.nombre_completo AS validated_by_nombre
         FROM dispatch_order_scans s
         LEFT JOIN usuarios u ON u.id = s.validated_by
         WHERE s.tenant_id = $1 AND s.folio_id = $2
         ORDER BY s.validated_at ASC`,
        [req.tenantId, req.params.id]
      )
      res.json({ scans: scansRes.rows })
    } catch (error) {
      console.error('Set scan sku error:', error)
      res.status(500).json({ error: 'Error registrando SKU' })
    }
  }
)

// Add order to folio
router.post('/:id/orders',
  authenticateToken, loadFullUser,
  requireDespachoValidar('crear'),
  async (req, res) => {
    try {
      const { outbound_order_no, destinatario = null, bultos = 1, bultos_esperados = null, notas = '', outbound_date = null } = req.body
      if (!outbound_order_no) return res.status(400).json({ error: 'outbound_order_no es requerido' })

      const outcome = await req.tTransaction(async (client) => {
        await lockDespachoWrites(client, req.tenantId)
        const run = (sql, params) => client.query(sql, params)
        const folioRes = await run(
          `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL FOR UPDATE`,
          [req.params.id, req.tenantId]
        )
        if (folioRes.rows.length === 0) return { status: 404, body: { error: 'Folio no encontrado' } }
        if (!['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
          return { status: 409, body: { error: 'El folio no acepta más órdenes' } }
        }

        // Reject duplicate within same folio
        const dupeRes = await run(
          `SELECT id FROM dispatch_folio_orders
           WHERE tenant_id = $1 AND folio_id = $2 AND outbound_order_no = $3`,
          [req.tenantId, req.params.id, outbound_order_no]
        )
        if (dupeRes.rows.length > 0) {
          return { status: 409, body: { error: 'Esta orden ya está registrada en este folio' } }
        }

        // Reject if the order is cancelled or belongs to another active/confirmed folio
        const conflicts = await findOrderConflicts(run, req.tenantId, [outbound_order_no], req.params.id)
        if (conflicts.length > 0) {
          return { status: 409, body: { error: conflictErrorMessage(conflicts), code: 'ORDER_ALREADY_IN_ACTIVE_FOLIO' } }
        }

        const result = await run(
          `INSERT INTO dispatch_folio_orders
             (tenant_id, folio_id, outbound_order_no, destinatario, bultos, bultos_esperados, notas, outbound_date)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           RETURNING *`,
          [req.tenantId, req.params.id, outbound_order_no, destinatario, bultos, bultos_esperados, notas || null, outbound_date || null]
        )
        await run(
          `UPDATE dispatch_folios SET estado = 'en_proceso', updated_at = now()
           WHERE id = $1 AND tenant_id = $2 AND estado = 'borrador'`,
          [req.params.id, req.tenantId]
        )
        return { result }
      })
      if (outcome.status) return res.status(outcome.status).json(outcome.body)
      const { result } = outcome
      const detail = await getFolioDetail(req, req.params.id)
      auditLog(req, 'DESPACHO_FOLIO_ORDER_ADD', 'dispatch_folio', req.params.id, {
        outbound_order_no,
      })
      res.status(201).json({ ...detail, added_order_id: result.rows[0].id })
    } catch (error) {
      console.error('Add order to folio error:', {
        message: error.message, code: error.code, detail: error.detail,
        constraint: error.constraint, table: error.table,
      })
      res.status(500).json({ error: 'Error agregando orden al folio' })
    }
  }
)

// Update order status in folio
router.put('/:id/orders/:orderId',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const { estado, notas, bultos, destinatario } = req.body
      const result = await req.tQuery(
        `UPDATE dispatch_folio_orders
         SET estado = COALESCE($1, estado),
             notas = COALESCE($2, notas),
             bultos = COALESCE($3, bultos),
             destinatario = COALESCE($4, destinatario)
         WHERE id = $5 AND folio_id = $6 AND tenant_id = $7
         RETURNING *`,
        [estado, notas, bultos, destinatario, req.params.orderId, req.params.id, req.tenantId]
      )
      if (result.rows.length === 0) return res.status(404).json({ error: 'Orden no encontrada en folio' })
      const detail = await getFolioDetail(req, req.params.id)
      res.json(detail)
    } catch (error) {
      console.error('Update folio order error:', error)
      res.status(500).json({ error: 'Error actualizando orden' })
    }
  }
)

// Add scan to order (accepts optional tarima_ref)
router.post('/:id/orders/:orderId/scans',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const { codigo_caja, tarima_ref = null, codigo_caja_previo = null, reetiquetado = false, es_sku = false } = req.body
      if (!codigo_caja?.trim()) return res.status(400).json({ error: 'codigo_caja requerido' })
      const codigoCaja = normalizeScanCode(codigo_caja)
      if (!codigoCaja) return res.status(400).json({ error: 'codigo_caja inválido' })
      // Normalized the same way as codigo_caja itself — otherwise a relabel/SKU
      // cascade pair can fail to cross-reference by exact string match even though
      // both originated from the same scanned code.
      const codigoCajaPrevio = codigo_caja_previo ? normalizeScanCode(codigo_caja_previo) : null

      // Folio check, insert and progress refresh share one transaction (was three separate
      // tenant transactions, i.e. three times the round trips for every scanned box).
      const editable = await req.tTransaction(async (client) => {
        const folioRes = await client.query(
          `SELECT f.estado
           FROM dispatch_folio_orders o
           JOIN dispatch_folios f ON f.id = o.folio_id AND f.tenant_id = o.tenant_id
           WHERE o.tenant_id = $1 AND f.id = $2 AND o.id = $3 AND f.deleted_at IS NULL`,
          [req.tenantId, req.params.id, req.params.orderId]
        )
        if (!folioRes.rows.length || !['borrador','en_proceso'].includes(folioRes.rows[0].estado)) return false

        await client.query(
          `INSERT INTO dispatch_order_scans (tenant_id, folio_id, folio_order_id, codigo_caja, tarima_ref, validated_by, codigo_caja_previo, reetiquetado, es_sku)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [req.tenantId, req.params.id, req.params.orderId, codigoCaja, tarima_ref || null, req.user.id, codigoCajaPrevio, reetiquetado === true, es_sku === true]
        )
        await client.query(ORDER_PROGRESS_BY_ID_SQL, [req.params.orderId, req.tenantId])
        return true
      })
      if (!editable) return res.status(409).json({ error: 'Folio no editable' })
      const detail = await getFolioDetail(req, req.params.id)
      res.json(detail)
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Código ya escaneado en esta orden' })
      console.error('Add order scan error:', error)
      res.status(500).json({ error: 'Error registrando escaneo' })
    }
  }
)

// Delete last scan of an order
router.delete('/:id/orders/:orderId/scans/last',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const lastRes = await req.tQuery(
        `SELECT id FROM dispatch_order_scans
         WHERE folio_order_id = $1 AND tenant_id = $2
         ORDER BY created_at DESC LIMIT 1`,
        [req.params.orderId, req.tenantId]
      )
      if (!lastRes.rows.length) return res.status(404).json({ error: 'No hay escaneos para eliminar' })

      await req.tQuery(
        `DELETE FROM dispatch_order_scans WHERE id = $1 AND tenant_id = $2`,
        [lastRes.rows[0].id, req.tenantId]
      )
      await syncOrderProgressById(req, req.params.orderId)
      const detail = await getFolioDetail(req, req.params.id)
      res.json(detail)
    } catch (error) {
      console.error('Delete last scan error:', error)
      res.status(500).json({ error: 'Error eliminando escaneo' })
    }
  }
)

// Set the internal product SKU on a box's own scan record (por_orden). The SKU
// lives on the same row as the box scan — never a separate record — so it never
// affects duplicate detection or box counts.
router.patch('/:id/orders/:orderId/scans/:scanId/sku',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const skuValor = String(req.body?.sku_valor || '').trim()
      if (!skuValor) return res.status(400).json({ error: 'sku_valor requerido' })

      const folioRes = await req.tQuery(
        `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.tenantId]
      )
      if (!folioRes.rows.length || !['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
        return res.status(409).json({ error: 'Folio no editable' })
      }

      const updateRes = await req.tQuery(
        `UPDATE dispatch_order_scans
         SET sku_valor = $1
         WHERE id = $2 AND folio_order_id = $3 AND tenant_id = $4
         RETURNING id`,
        [skuValor, req.params.scanId, req.params.orderId, req.tenantId]
      )
      if (updateRes.rows.length === 0) return res.status(404).json({ error: 'Escaneo no encontrado' })

      const detail = await getFolioDetail(req, req.params.id)
      res.json(detail)
    } catch (error) {
      console.error('Set order scan sku error:', error)
      res.status(500).json({ error: 'Error registrando SKU' })
    }
  }
)

// Remove an order from destination validation, including its folio-level scans
router.delete('/:id/destination-orders/:orderId',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const removed = await req.tTransaction(async (client) => {
        const folioRes = await client.query(
          `SELECT estado, tipo FROM dispatch_folios
           WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
          [req.params.id, req.tenantId]
        )
        if (folioRes.rows.length === 0) return { status: 404, error: 'Folio no encontrado' }
        if (!['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
          return { status: 409, error: 'El folio ya no se puede modificar' }
        }

        const orderRes = await client.query(
          `SELECT id, outbound_order_no
           FROM dispatch_folio_orders
           WHERE id = $1 AND folio_id = $2 AND tenant_id = $3
           FOR UPDATE`,
          [req.params.orderId, req.params.id, req.tenantId]
        )
        if (orderRes.rows.length === 0) return { status: 404, error: 'Orden no encontrada en folio' }

        const order = orderRes.rows[0]
        const scansDelRes = await client.query(
          `DELETE FROM dispatch_order_scans
           WHERE tenant_id = $1
             AND folio_id = $2
             AND (
               folio_order_id = $3
               OR matched_order_no = $4
             )
           RETURNING id`,
          [req.tenantId, req.params.id, order.id, order.outbound_order_no]
        )

        await client.query(
          `DELETE FROM dispatch_folio_orders
           WHERE id = $1 AND folio_id = $2 AND tenant_id = $3`,
          [req.params.orderId, req.params.id, req.tenantId]
        )

        await client.query(
          `UPDATE dispatch_folios SET updated_at = now()
           WHERE id = $1 AND tenant_id = $2`,
          [req.params.id, req.tenantId]
        )

        return { order, removedScans: scansDelRes.rows.length }
      })

      if (removed?.status) return res.status(removed.status).json({ error: removed.error })

      auditLog(req, 'DESPACHO_DESTINO_ORDER_REMOVE', 'dispatch_folio_order', removed.order.id, {
        folio_id: req.params.id,
        outbound_order_no: removed.order.outbound_order_no,
        removed_scans: removed.removedScans,
      })

      const detail = await getFolioDetail(req, req.params.id)
      res.json({ ...detail, removed_order_id: removed.order.id, removed_scans: removed.removedScans })
    } catch (error) {
      console.error('Remove destination folio order error:', error)
      res.status(500).json({ error: 'Error retirando orden del destino' })
    }
  }
)

// Remove order from folio
router.delete('/:id/orders/:orderId',
  authenticateToken, loadFullUser,
  requireDespachoValidar('eliminar'),
  async (req, res) => {
    try {
      const folioRes = await req.tQuery(
        `SELECT estado FROM dispatch_folios WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.tenantId]
      )
      if (folioRes.rows.length === 0) return res.status(404).json({ error: 'Folio no encontrado' })
      if (!['borrador','en_proceso'].includes(folioRes.rows[0].estado)) {
        return res.status(409).json({ error: 'El folio ya no se puede modificar' })
      }
      await req.tQuery(
        `DELETE FROM dispatch_folio_orders WHERE id = $1 AND folio_id = $2 AND tenant_id = $3`,
        [req.params.orderId, req.params.id, req.tenantId]
      )
      const detail = await getFolioDetail(req, req.params.id)
      res.json(detail)
    } catch (error) {
      console.error('Remove folio order error:', error)
      res.status(500).json({ error: 'Error eliminando orden del folio' })
    }
  }
)

// Close folio
router.post('/:id/cerrar',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const result = await req.tQuery(
        `UPDATE dispatch_folios
         SET estado = 'cerrado', fecha_salida = COALESCE(fecha_salida, now()), updated_at = now()
         WHERE id = $1 AND tenant_id = $2 AND estado = 'en_proceso' AND deleted_at IS NULL
         RETURNING *`,
        [req.params.id, req.tenantId]
      )
      if (result.rows.length === 0) return res.status(409).json({ error: 'Solo se puede cerrar un folio en proceso' })
      auditLog(req, 'DESPACHO_FOLIO_CERRAR', 'dispatch_folio', req.params.id, {})
      res.json({ folio: result.rows[0] })
    } catch (error) {
      console.error('Cerrar folio error:', error)
      res.status(500).json({ error: 'Error cerrando folio' })
    }
  }
)

// Reopen folio — set closed folio back to en_proceso
router.post('/:id/reabrir',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const result = await req.tQuery(
        `UPDATE dispatch_folios
         SET estado = 'en_proceso', updated_at = now()
         WHERE id = $1 AND tenant_id = $2 AND estado = 'cerrado' AND deleted_at IS NULL
         RETURNING *`,
        [req.params.id, req.tenantId]
      )
      if (result.rows.length === 0) return res.status(409).json({ error: 'Solo se puede reabrir un folio cerrado' })
      auditLog(req, 'DESPACHO_FOLIO_REABRIR', 'dispatch_folio', req.params.id, {})
      res.json({ folio: result.rows[0] })
    } catch (error) {
      console.error('Reabrir folio error:', error)
      res.status(500).json({ error: 'Error reabriendo folio' })
    }
  }
)

// Cancel folio — requires actualizar or higher (not eliminar)
router.post('/:id/cancelar',
  authenticateToken, loadFullUser,
  requireDespachoValidar('actualizar'),
  async (req, res) => {
    try {
      const result = await req.tQuery(
        `UPDATE dispatch_folios
         SET estado = 'cancelado', updated_at = now()
         WHERE id = $1 AND tenant_id = $2 AND estado IN ('borrador','en_proceso') AND deleted_at IS NULL
         RETURNING *`,
        [req.params.id, req.tenantId]
      )
      if (result.rows.length === 0) return res.status(409).json({ error: 'El folio no se puede cancelar' })
      auditLog(req, 'DESPACHO_FOLIO_CANCELAR', 'dispatch_folio', req.params.id, {
        folio_numero: result.rows[0].folio_numero,
      })
      res.json({ folio: result.rows[0] })
    } catch (error) {
      console.error('Cancelar folio error:', error)
      res.status(500).json({ error: 'Error cancelando folio' })
    }
  }
)

// Delete folio — only cancelled folios, requires eliminar
router.delete('/:id',
  authenticateToken, loadFullUser,
  requirePermission('despacho.folios', 'eliminar'),
  async (req, res) => {
    try {
      const result = await req.tQuery(
        `UPDATE dispatch_folios
         SET deleted_at = now(), updated_at = now()
         WHERE id = $1 AND tenant_id = $2 AND estado = 'cancelado' AND deleted_at IS NULL
         RETURNING id`,
        [req.params.id, req.tenantId]
      )
      if (result.rows.length === 0) {
        return res.status(409).json({ error: 'Solo se pueden eliminar folios cancelados' })
      }
      auditLog(req, 'DESPACHO_FOLIO_DELETE', 'dispatch_folio', req.params.id, {})
      res.json({ ok: true })
    } catch (error) {
      console.error('Delete folio error:', error)
      res.status(500).json({ error: 'Error eliminando folio' })
    }
  }
)

export default router
