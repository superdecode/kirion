import { lockSurtidoWrites } from './surtidoWriteLock.js'
import { checkModuleLimitForUpdate } from '../../middleware/usageGuard.js'
import { checkBoxes, effectiveExpectedBoxes } from './surtidoImportChecks.js'
import { lockOrderSession, readBoxCounts, sessionState } from './surtidoImportData.js'
import { upsertOrderTrackingSnapshot } from './orderTracking.js'
import { SURTIDO_COUNT_QUERY } from './surtidoLimits.js'

export async function createSurtidoBatch(client, { tenantId, fileName, totalRows, importedBy }) {
  const { rows } = await client.query(
    `INSERT INTO import_batches (tenant_id, modulo, file_name, total_rows, rejected_count, imported_by)
     VALUES ($1, 'surtido', $2, $3, $3, $4) RETURNING id`, [tenantId, fileName, totalRows, importedBy],
  )
  return rows[0].id
}

async function createOrRecoverSession(client, { tenantId, batchId, reference, record }) {
  const { orderNo, thirdOrderNo, operatorId, totalExpected, startedAt, notes, receiverName,
    logisticsTrackNo, logisticsChannel, outboundDeliveryAt, sheetExpectedBoxes } = record
  await client.query('SAVEPOINT surtido_session')
  try {
    const { rows } = await client.query(
      `INSERT INTO pick_sessions
         (tenant_id, outbound_order_no, third_order_no, operator_id, total_expected, started_at, notes,
          receiver_name, logistics_track_no, logistics_channel, outbound_delivery_at, expected_boxes,
          import_batch_id, import_reference, status, total_scanned)
       VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,'open',0)
       RETURNING id, status`,
      [tenantId, orderNo, thirdOrderNo, operatorId, totalExpected, startedAt, notes, receiverName,
        logisticsTrackNo, logisticsChannel, outboundDeliveryAt, JSON.stringify(sheetExpectedBoxes), batchId, reference],
    )
    await client.query('RELEASE SAVEPOINT surtido_session')
    return { row: rows[0], created: true }
  } catch (error) {
    if (error.code !== '23505') throw error
    await client.query('ROLLBACK TO SAVEPOINT surtido_session')
    await client.query('RELEASE SAVEPOINT surtido_session')
    const row = await lockOrderSession(client, tenantId, orderNo)
    if (!row) throw error
    return { row, created: false }
  }
}

async function insertEvents(client, sessionId, tenantId, batchId, events, canonicalByRow) {
  const tuples = events.map((_, index) => {
    const p = (offset) => `$${4 + 8 * index + offset}`
    return `($1,$2,$3,${p(0)},${p(1)},${p(2)},${p(3)},${p(4)},${p(5)},${p(6)},${p(7)}::timestamptz,'ok','scanner',NULL)`
  })
  await client.query(
    `INSERT INTO pick_events
       (session_id, tenant_id, import_batch_id, scanned_code, normalized_code, matched_box_type, quantity,
        ubicacion_nota, operator_id, tarima_ref, scanned_at, scan_result, input_method, matched_sku)
     VALUES ${tuples.join(',')}`,
    [sessionId, tenantId, batchId, ...events.flatMap((event) => [
      event.rawCode, event.code, canonicalByRow.get(event.row), event.quantity, event.ubicacion, event.operatorId, event.tarimaRef, event.scannedAt,
    ])],
  )
}

async function markBoxes(client, tenantId, orderNo, events) {
  const boxes = new Map()
  for (const event of events) {
    for (const code of [event.code, event.code.replace(/-/g, '/'), event.code.replace(/\//g, '-')]) {
      if (!boxes.has(code)) boxes.set(code, event.operatorEmail)
    }
  }
  const tuples = [...boxes].map((_, i) => `($1,$2,$${3 + 2 * i},'validada',$${4 + 2 * i})`)
  await client.query(
    `INSERT INTO pick_box_status (tenant_id, outbound_order_no, box_code, estado, updated_by)
     VALUES ${tuples.join(',')} ON CONFLICT (tenant_id, outbound_order_no, box_code) DO NOTHING`,
    [tenantId, orderNo, ...[...boxes].flat()],
  )
}

async function refreshTotals(client, sessionId, tenantId, record) {
  await client.query(
    `UPDATE pick_sessions
     SET total_scanned = (SELECT COALESCE(SUM(COALESCE(quantity, 1)), 0) FROM pick_events
                          WHERE session_id = $1 AND tenant_id = $2 AND scan_result = 'ok'),
         updated_at = now()
     WHERE id = $1 AND tenant_id = $2`, [sessionId, tenantId],
  )
  await client.query(
    `UPDATE pick_sessions s SET ubicacion_nota = dominant.ubicacion_nota
     FROM (SELECT ubicacion_nota FROM pick_events
           WHERE session_id = $1 AND tenant_id = $2 AND scan_result = 'ok'
             AND NULLIF(TRIM(ubicacion_nota), '') IS NOT NULL
           GROUP BY ubicacion_nota
           ORDER BY COUNT(*) DESC, MIN(scanned_at) ASC NULLS LAST, ubicacion_nota ASC LIMIT 1) dominant
     WHERE s.id = $1 AND s.tenant_id = $2`, [sessionId, tenantId],
  )
  const { rows: [session] } = await client.query(
    `SELECT status, total_expected, total_scanned, completed_at,
            (SELECT MAX(scanned_at) FROM pick_events WHERE session_id = $1 AND tenant_id = $2 AND scan_result = 'ok') AS last_scan_at
     FROM pick_sessions WHERE id = $1 AND tenant_id = $2`, [sessionId, tenantId],
  )
  if (session.status !== 'open' || !(session.total_expected > 0) || session.total_scanned < session.total_expected) return session.status
  await client.query(
    `UPDATE pick_sessions SET status = 'complete', completed_at = COALESCE(completed_at, $3::timestamptz)
     WHERE id = $1 AND tenant_id = $2 AND status = 'open'`, [sessionId, tenantId, session.last_scan_at],
  )
  await client.query(
    `INSERT INTO pick_order_tracking
       (tenant_id, outbound_order_no, third_order_no, status, validation_completed_at, validated_by)
     VALUES ($1,$2,$3,'complete',$4::timestamptz,$5)
     ON CONFLICT (tenant_id, outbound_order_no) DO UPDATE SET
       third_order_no = COALESCE(pick_order_tracking.third_order_no, EXCLUDED.third_order_no),
       status = 'complete', validation_completed_at = EXCLUDED.validation_completed_at,
       validated_by = EXCLUDED.validated_by, updated_at = now()`,
    [tenantId, record.orderNo, record.thirdOrderNo, session.last_scan_at, record.events.at(-1).operatorName],
  )
  return 'complete'
}

export async function writeSurtidoOrder(client, args) {
  const { tenantId, batchId, record, isOutOfTime = () => false } = args
  const { orderNo, events } = record
  await lockSurtidoWrites(client, tenantId)
  if (isOutOfTime()) return { code: 'NOT_PROCESSED' }
  const readTracking = async () => {
    const { rows } = await client.query(
      'SELECT status FROM pick_order_tracking WHERE tenant_id = $1 AND outbound_order_no = $2 FOR UPDATE', [tenantId, orderNo],
    )
    return rows[0]
  }
  let tracking = await readTracking()
  if (!tracking) {
    const usage = await checkModuleLimitForUpdate(client, tenantId, 'surtido_limit', SURTIDO_COUNT_QUERY)
    // Otra operacion pudo crear el seguimiento antes de que se obtuviera el bloqueo del plan.
    tracking = await readTracking()
    if (!tracking && usage.limited) return { code: 'PLAN_LIMIT_REACHED' }
  }
  if (tracking?.status === 'cancelled') {
    return { errors: events.map((event) => ({ row: event.row, field: 'orden_salida', code: 'ORDER_CANCELLED' })) }
  }
  if (isOutOfTime()) return { code: 'NOT_PROCESSED' }
  const { rows: operators } = await client.query(
    `SELECT id FROM usuarios WHERE tenant_id = $1 AND estado = 'ACTIVO'
     AND id = ANY($2::int[]) FOR SHARE`, [tenantId, [...new Set(events.map((event) => event.operatorId))]],
  )
  const active = new Set(operators.map((operator) => operator.id))
  const operatorErrors = events.filter((event) => !active.has(event.operatorId))
    .map((event) => ({ row: event.row, field: 'operador', code: 'UNKNOWN_OPERATOR' }))
  if (operatorErrors.length) return { errors: operatorErrors }
  if (isOutOfTime()) return { code: 'NOT_PROCESSED' }
  const existing = await lockOrderSession(client, tenantId, orderNo)
  const { row, created } = existing ? { row: existing, created: false } : await createOrRecoverSession(client, args)
  const query = (sql, params) => client.query(sql, params)
  const session = sessionState(row, created ? [] : await readBoxCounts(query, tenantId, [row.id]))
  const expectedBoxes = effectiveExpectedBoxes(session, { expectedBoxes: record.sheetExpectedBoxes })
  const { errors, canonicalByRow } = checkBoxes(events, { expectedBoxes, okCounts: session.okCounts })
  if (errors.length) return { errors }
  const notes = [row.notes, record.notes].filter(Boolean).join(' | ') || null
  await client.query(
    `UPDATE pick_sessions SET total_expected = GREATEST(COALESCE(total_expected, 0), $3),
        expected_boxes = $4::jsonb, notes = $5
     WHERE id = $1 AND tenant_id = $2`,
    [row.id, tenantId, record.totalExpected, JSON.stringify(expectedBoxes), created ? record.notes : notes],
  )
  await insertEvents(client, row.id, tenantId, batchId, events, canonicalByRow)
  await markBoxes(client, tenantId, orderNo, events)
  await upsertOrderTrackingSnapshot(client, tenantId, orderNo, {
    third_order_no: record.thirdOrderNo, receiver_name: record.receiverName,
    logistics_track_no: record.logisticsTrackNo, logistics_channel: record.logisticsChannel,
    outbound_delivery_at: record.outboundDeliveryAt, outbound_box_count: record.totalExpected,
  })
  const status = await refreshTotals(client, row.id, tenantId, record)
  await client.query(
    `UPDATE import_batches SET created_count = created_count + $3, rejected_count = rejected_count - $3
     WHERE id = $1 AND tenant_id = $2`, [batchId, tenantId, events.length],
  )
  return { session: { id: row.id, created, status } }
}
