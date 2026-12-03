import { randomUUID } from 'node:crypto'
import { tenantLockKey } from '../../../shared/utils/tenantLock.js'
import { refreshRecepcionOrderState } from './orderState.js'

export async function createRecepcionBatch(client, { tenantId, fileName, totalRows, importedBy }) {
  const { rows } = await client.query(
    `INSERT INTO import_batches (tenant_id, modulo, file_name, total_rows, rejected_count, imported_by)
     VALUES ($1,'recepcion',$2,$3,$3,$4) RETURNING id`,
    [tenantId, fileName, totalRows, importedBy],
  )
  return rows[0].id
}

export async function lockRecepcionImport(client, tenantId) {
  await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [tenantLockKey(tenantId, 'recepcion-import')])
}

export async function lockRecepcionFolio(client, tenantId, day) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`recepcion-folio:${tenantId}:${day}`])
}

export async function insertRecepcionOrder(client, { tenantId, day, batchId, reference, record, importedBy }) {
  const prefix = `INB-${day.replaceAll('-', '')}-`
  const sequence = await client.query(
    `SELECT COALESCE(MAX(NULLIF(SUBSTRING(folio FROM $2), '')::int), 0) AS max_seq
     FROM inbound_orders WHERE tenant_id = $1 AND folio LIKE $3`,
    [tenantId, `^${prefix}([0-9]+)$`, `${prefix}%`],
  )
  const folio = prefix + String(Number(sequence.rows[0].max_seq) + 1).padStart(4, '0')
  const { rows } = await client.query(
    `INSERT INTO inbound_orders
      (tenant_id, folio, cliente, total_cajas, responsable_id, created_at, import_batch_id, import_reference, validation_config)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'{"mode":"ubicacion"}'::jsonb)
     RETURNING id, folio`,
    [tenantId, folio, record.cliente, record.boxCount, importedBy, record.createdAt, batchId, reference],
  )
  return rows[0]
}

export async function insertRecepcionLines(client, { tenantId, orderId, batchId, scans }) {
  // Los IDs se asignan antes del INSERT para enlazar cada evento con su linea.
  const withIds = scans.map((scan) => ({ ...scan, lineId: randomUUID() }))
  await client.query(
    `INSERT INTO inbound_lines
      (tenant_id, order_id, custom_box_barcode, id, estado_validacion, validated_by, validated_at, import_batch_id)
     SELECT $1, $2, input.code, input.id, 'validada', input.operator_id, input.scanned_at, $3
     FROM unnest($4::text[], $5::uuid[], $6::int[], $7::timestamptz[]) AS input(code, id, operator_id, scanned_at)`,
    [tenantId, orderId, batchId, withIds.map(({ code }) => code), withIds.map(({ lineId }) => lineId),
      withIds.map(({ operatorId }) => operatorId), withIds.map(({ scannedAt }) => scannedAt)],
  )
  return withIds
}

export async function validatePendingRecepcionLines(client, { tenantId, orderId, batchId, scans }) {
  const { rows } = await client.query(
    `UPDATE inbound_lines AS l
     SET estado_validacion = 'validada', validated_by = input.operator_id,
         validated_at = input.scanned_at, import_batch_id = $3
     FROM unnest($4::uuid[], $5::text[], $6::int[], $7::timestamptz[]) AS input(id, code, operator_id, scanned_at)
     WHERE l.tenant_id = $1 AND l.order_id = $2 AND l.id = input.id
       AND l.estado_validacion = 'pendiente' AND trim(l.custom_box_barcode) = input.code
     RETURNING l.id`,
    [tenantId, orderId, batchId, scans.map(({ lineId }) => lineId), scans.map(({ code }) => code),
      scans.map(({ operatorId }) => operatorId), scans.map(({ scannedAt }) => scannedAt)],
  )
  return new Set(rows.map(({ id }) => id))
}

export async function lockExistingRecepcionOrder(client, tenantId, orderId) {
  // Igual que el escaneo normal, las lineas se bloquean antes que su orden.
  const { rows } = await client.query(
    `SELECT id, folio, estado, validation_config->>'mode' AS mode
     FROM inbound_orders WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE`,
    [tenantId, orderId],
  )
  return rows[0]
}

export async function finishRecepcionImportGroup(client, { tenantId, orderId, batchId, scans }) {
  await client.query(
    `INSERT INTO inbound_scan_events
      (tenant_id, order_id, line_id, codigo_escaneado, match_field, sku_asociado, resultado,
       scanned_by, ubicacion, scanned_at, import_batch_id)
     SELECT $1, $2, input.line_id, input.code, 'custom_box_barcode', input.sku, 'correcto',
            input.operator_id, input.ubicacion, input.scanned_at, $3
     FROM unnest($4::uuid[], $5::text[], $6::text[], $7::int[], $8::text[], $9::timestamptz[])
       AS input(line_id, code, sku, operator_id, ubicacion, scanned_at)`,
    [tenantId, orderId, batchId, scans.map(({ lineId }) => lineId), scans.map(({ code }) => code),
      scans.map(({ sku }) => sku ?? null), scans.map(({ operatorId }) => operatorId),
      scans.map(({ ubicacion }) => ubicacion), scans.map(({ scannedAt }) => scannedAt)],
  )
  await refreshRecepcionOrderState(client, tenantId, orderId)
  await client.query(
    `UPDATE import_batches SET created_count = created_count + $3, rejected_count = rejected_count - $3
     WHERE id = $1 AND tenant_id = $2`,
    [batchId, tenantId, scans.length],
  )
}
