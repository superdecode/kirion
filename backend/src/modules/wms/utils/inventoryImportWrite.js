import {
  tenantLockKey, generateInventorySectionCode, generatedTarimaCode, normalizeInventoryScanBatch,
  prepareInventoryScanRows, insertInventoryScanRows, recordInventoryContribution,
} from './inventorySession.js'
import { findExistingCodes, scanLookup, dayCodeKey, secondaryCodes } from './inventoryImportData.js'
import { localDay } from '../../../shared/import/importCore.js'

/**
 * Escritura de un registro importado de Inventario. Replica POST /inventory-session
 * (codigos PAL, notas y totales) para que se le puedan agregar cajas despues.
 */

const INSERT_BATCH_SQL = `INSERT INTO import_batches
    (tenant_id, modulo, file_name, total_rows, rejected_count, imported_by)
  VALUES ($1,'inventario',$2,$3,$3,$4)
  RETURNING id`

const INSERT_SESSION_SQL = `INSERT INTO inv_sessions
    (tenant_id, operator_id, scan_type, status, started_at, completed_at, notes, ubicacion_id,
     tarima_code, origin_location, total_scans, total_ok, total_blocked, total_nowms, active_seconds,
     import_batch_id, import_reference)
  VALUES ($1,$2,$3,'saved',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
  RETURNING id, tarima_code`

const MARK_SCANS_SQL = 'UPDATE inv_scans SET import_batch_id = $1 WHERE session_id = $2 AND tenant_id = $3'

// Los contadores cambian en la misma transaccion que el grupo: siempre cuadran.
const COUNT_GROUP_SQL = `UPDATE import_batches
  SET created_count = created_count + $3, rejected_count = rejected_count - $3
  WHERE id = $1 AND tenant_id = $2`

// El lote nace con todas las filas como omitidas.
export async function createImportBatch(client, { tenantId, fileName, totalRows, importedBy }) {
  const result = await client.query(INSERT_BATCH_SQL, [tenantId, fileName, totalRows, importedBy])
  return result.rows[0].id
}

// Igual que la captura: unificado usa un solo grupo y clasificacion uno por estado.
function bucketOf(scanType, scan) {
  return scanType === 'clasificacion' ? scan.scan_status : 'unificado'
}

function assignTarimas(scanType, scans, sectionCode) {
  const buckets = [...new Set(scans.map((scan) => bucketOf(scanType, scan)))]
  const codes = new Map(buckets.map((bucket, index) => [bucket, generatedTarimaCode(sectionCode, index)]))
  return {
    tarimas: Object.fromEntries(codes),
    scans: scans.map((scan) => ({ ...scan, group_assignment: codes.get(bucketOf(scanType, scan)) })),
  }
}

function sessionNotes(record, sectionCode, tarimas) {
  if (record.scanType !== 'clasificacion') return record.notes
  return JSON.stringify({ section_code: sectionCode, tarimas, previous_notes: record.notes })
}

function statusTotals(scans) {
  const count = (status) => scans.filter((scan) => scan.scan_status === status).length
  return [scans.length, count('ok'), count('blocked'), count('nowms')]
}

async function insertSession(client, { tenantId, tz, batchId, reference, record }) {
  const batch = normalizeInventoryScanBatch(record.scans)
  const sectionCode = await generateInventorySectionCode(client, tenantId, tz, batch.startedAt)
  const { tarimas, scans } = assignTarimas(record.scanType, batch.normalizedScans, sectionCode)
  const result = await client.query(INSERT_SESSION_SQL, [
    tenantId, record.operatorId, record.scanType, batch.startedAt, batch.completedAt,
    sessionNotes(record, sectionCode, tarimas), record.ubicacionId, sectionCode,
    record.originLocation || null, ...statusTotals(scans), batch.activeSeconds, batchId, reference,
  ])
  return { session: result.rows[0], scans, batch }
}

async function insertScans(client, { tenantId, batchId, operatorId, session, scans, batch }) {
  const rows = prepareInventoryScanRows(scans, batch.startedAt)
  const owner = { sessionId: session.id, tenantId, operatorId }
  await insertInventoryScanRows(client, { ...owner, rows, fallbackAt: batch.startedAt })
  await client.query(MARK_SCANS_SQL, [batchId, session.id, tenantId])
  await recordInventoryContribution(client, {
    ...owner, scansAdded: rows.length, firstScanAt: batch.startedAt,
    lastScanAt: batch.completedAt, activeSeconds: batch.activeSeconds,
  })
}

/**
 * Escribe un grupo valido. Debe correr dentro de su propia transaccion.
 *
 * @returns {Promise<{duplicates: number[]} | {tarimaCode: string}>} duplicates son
 *   las posiciones de `record.scans` cuyo codigo ya esta registrado; no escribe nada.
 */
export async function writeImportGroup(client, { tenantId, tz, batchId, group }) {
  await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [tenantLockKey(tenantId, 'inventory-section')])
  const { record, reference } = group
  // Despues del lock: ve lo confirmado por grupos y peticiones anteriores.
  const existing = await findExistingCodes(
    (sql, params) => client.query(sql, params), tenantId, scanLookup(record.scans, tz)
  )
  const isRegistered = (scan) => [scan.normalized_code, ...secondaryCodes(scan.code2)]
    .some((code) => existing.has(dayCodeKey(localDay(scan.scanned_at, tz), code)))
  const duplicates = record.scans.flatMap((scan, index) => (isRegistered(scan) ? [index] : []))
  if (duplicates.length > 0) return { duplicates }

  const written = await insertSession(client, { tenantId, tz, batchId, reference, record })
  await insertScans(client, { tenantId, batchId, operatorId: record.operatorId, ...written })
  await client.query(COUNT_GROUP_SQL, [batchId, tenantId, record.scans.length])
  return { tarimaCode: written.session.tarima_code }
}
