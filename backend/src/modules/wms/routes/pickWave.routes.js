import { Router } from 'express'
import { UUID_RE } from '../../../config/database.js'
import { authenticateToken, loadFullUser } from '../../../shared/middleware/auth.js'
import { requirePermission } from '../../../shared/middleware/permissions.js'
import { validateWavesPayload } from '../utils/pickWavePayload.js'

const router = Router()
const canView = [authenticateToken, loadFullUser, requirePermission('surtido.ordenes', 'ver')]
const canEdit = [authenticateToken, loadFullUser, requirePermission('surtido.ordenes', 'actualizar')]

function fail(res, err, label) {
  console.error(`${label} error:`, err.message)
  if (err.code === '23505') {
    return res.status(409).json({ success: false, error: 'Alguna orden ya está en otra ola. Actualiza y vuelve a intentar.' })
  }
  if (err.code === '42P01') {
    return res.status(503).json({ success: false, error: 'Falta activar las olas en la base de datos (migración 131)' })
  }
  return res.status(500).json({ success: false, error: 'Error en olas de surtido' })
}

router.get('/', ...canView, async (req, res) => {
  try {
    const result = await req.tQuery(
      `SELECT w.id, w.wave_number, w.destination, w.surtidor_id, w.surtidor_nombre, w.status, w.created_at,
              COALESCE(jsonb_agg(jsonb_build_object('obc', o.outbound_order_no, 'destination', o.destination, 'boxes', o.box_codes)
                       ORDER BY o.position) FILTER (WHERE o.id IS NOT NULL), '[]') AS orders
         FROM pick_waves w
         LEFT JOIN pick_wave_orders o ON o.wave_id = w.id AND o.released_at IS NULL
        WHERE w.tenant_id = $1 AND w.status = 'active'
        GROUP BY w.id
        ORDER BY w.created_at DESC, w.wave_number DESC
        LIMIT 200`,
      [req.tenantId]
    )
    res.json({ success: true, data: result.rows })
  } catch (err) { fail(res, err, 'GET pick-waves') }
})

router.post('/', ...canEdit, async (req, res) => {
  const validation = validateWavesPayload(req.body)
  if (!validation.ok) return res.status(400).json({ success: false, error: validation.error })
  try {
    const data = await req.tTransaction(async (client) => {
      // Serialises wave numbering per tenant.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pick_waves:${req.tenantId}`])
      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }).slice(2).replace(/-/g, '')
      const count = await client.query(
        'SELECT COUNT(*)::int AS n FROM pick_waves WHERE tenant_id = $1 AND wave_number LIKE $2',
        [req.tenantId, `OLA${day}-%`]
      )
      const created = []
      for (const [i, wave] of req.body.waves.entries()) {
        const number = `OLA${day}-${String(count.rows[0].n + i + 1).padStart(2, '0')}`
        const inserted = await client.query(
          `INSERT INTO pick_waves (tenant_id, wave_number, destination, created_by)
           VALUES ($1, $2, $3, $4) RETURNING id, wave_number, destination`,
          [req.tenantId, number, wave.destination, req.fullUser?.nombre_completo || null]
        )
        await client.query(
          `INSERT INTO pick_wave_orders (wave_id, tenant_id, outbound_order_no, position, destination, box_codes)
           SELECT $1, $2, o->>'obc', ord::int, o->>'destination', o->'boxes'
             FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS t(o, ord)`,
          [inserted.rows[0].id, req.tenantId, JSON.stringify(wave.orders)]
        )
        created.push({ ...inserted.rows[0], orders: wave.orders })
      }
      return created
    })
    res.status(201).json({ success: true, data })
  } catch (err) { fail(res, err, 'POST pick-waves') }
})

router.patch('/:id', ...canEdit, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ success: false, error: 'Ola inválida' })
  try {
    const surtidorId = Number(req.body?.surtidor_id) || null
    let nombre = null
    if (surtidorId) {
      const s = await req.tQuery('SELECT nombre FROM pick_surtidores WHERE id = $1 AND tenant_id = $2', [surtidorId, req.tenantId])
      if (!s.rows.length) return res.status(400).json({ success: false, error: 'Surtidor inválido' })
      nombre = s.rows[0].nombre
    }
    const result = await req.tQuery(
      `UPDATE pick_waves SET surtidor_id = $1, surtidor_nombre = $2, updated_at = now()
        WHERE id = $3 AND tenant_id = $4 AND status = 'active' RETURNING id`,
      [surtidorId, nombre, req.params.id, req.tenantId]
    )
    if (!result.rows.length) return res.status(404).json({ success: false, error: 'Ola no encontrada' })
    res.json({ success: true })
  } catch (err) { fail(res, err, 'PATCH pick-waves') }
})

// Releases one order (?obc=) or, without it, cancels the whole wave.
router.delete('/:id', ...canEdit, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ success: false, error: 'Ola inválida' })
  const obc = req.query.obc ? String(req.query.obc) : null
  try {
    await req.tTransaction(async (client) => {
      await client.query(
        `UPDATE pick_wave_orders SET released_at = now()
          WHERE wave_id = $1 AND tenant_id = $2 AND released_at IS NULL
            AND ($3::text IS NULL OR outbound_order_no = $3)`,
        [req.params.id, req.tenantId, obc]
      )
      await client.query(
        `UPDATE pick_waves w SET status = 'cancelled', updated_at = now()
          WHERE w.id = $1 AND w.tenant_id = $2
            AND NOT EXISTS (SELECT 1 FROM pick_wave_orders o WHERE o.wave_id = w.id AND o.released_at IS NULL)`,
        [req.params.id, req.tenantId]
      )
    })
    res.json({ success: true })
  } catch (err) { fail(res, err, 'DELETE pick-waves') }
})

export default router
