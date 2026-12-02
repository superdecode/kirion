import crypto from 'crypto'
import { getToday, CDMX_TZ } from '../../../shared/utils/dateUtils.js'
import { normalizeScanCode } from '../../../shared/utils/codeNormalization.js'
import { normalizeOptionalText } from './pickBoxes.js'

/**
 * Helpers de sesion de inventario.
 *
 * Extraidos de wms.routes.js para que otras rutas creen sesiones con las mismas
 * reglas, sin duplicar la logica.
 */

export const INV_SCAN_STATUSES = new Set(['ok', 'blocked', 'nowms'])

export function tenantLockKey(tenantId, suffix = '') {
  const buf = crypto.createHash('sha256').update(`${tenantId}:${suffix}`).digest()
  const val = buf.readBigUInt64BE(0) & BigInt('0x7FFFFFFFFFFFFFFF')
  return val.toString()
}

export function dateKeyInTZ(value, tz = CDMX_TZ) {
  const date = new Date(value || Date.now())
  if (Number.isNaN(date.getTime())) return getToday(tz).replace(/-/g, '')
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(date).replace(/-/g, '')
}

export function isValidSectionCode(code) {
  return /^SEC-\d{8}M\d{2,}$/.test(String(code || '').trim())
}

export async function generateInventorySectionCode(client, tenantId, tz, referenceDate = null) {
  const dayKey = dateKeyInTZ(referenceDate || Date.now(), tz)
  const seqRes = await client.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING(tarima_code FROM 14) AS INTEGER)), 0) + 1 AS n
     FROM inv_sessions
     WHERE tenant_id = $1
       AND tarima_code LIKE $2
       AND tarima_code ~ '^SEC-[0-9]{8}M[0-9]+$'`,
    [tenantId, `SEC-${dayKey}M%`]
  )
  return `SEC-${dayKey}M${String(seqRes.rows[0].n).padStart(2, '0')}`
}

export function generatedTarimaCode(sectionCode, index) {
  const dayMatch = String(sectionCode || '').match(/^SEC-(\d{8})M\d+$/)
  const dayKey = dayMatch ? dayMatch[1] : getToday().replace(/-/g, '')
  return `PAL-${dayKey}-${String(index + 1).padStart(2, '0')}`
}

// ── Inventory scan batch helpers (shared by session create and session append) ──

// Stamps every scan with a valid ISO scanned_at and reports the batch's own span.
// activeSeconds is the span of THIS batch alone — when the batch is appended to an
// existing tarima, only this span is added to the tarima's active time, never the idle
// gap since the previous batch closed.
export function normalizeInventoryScanBatch(scans = []) {
  const normalizedScans = scans.map((scan) => {
    const scannedAt = scan?.scanned_at ? new Date(scan.scanned_at) : new Date()
    return {
      ...scan,
      scanned_at: Number.isNaN(scannedAt.getTime()) ? new Date().toISOString() : scannedAt.toISOString(),
    }
  })
  const times = normalizedScans
    .map((scan) => new Date(scan.scanned_at).getTime())
    .filter((value) => Number.isFinite(value))
  const firstMs = times.length > 0 ? Math.min(...times) : Date.now()
  const lastMs = times.length > 0 ? Math.max(...times) : Date.now()
  return {
    normalizedScans,
    startedAt: new Date(firstMs).toISOString(),
    completedAt: new Date(lastMs).toISOString(),
    activeSeconds: Math.max(0, Math.floor((lastMs - firstMs) / 1000)),
  }
}

export function prepareInventoryScanRows(scans, fallbackAt) {
  return scans.map((scan, index) => {
    const scannedCode = normalizeOptionalText(
      scan.scanned_code || scan.raw || scan.code || scan.normalized_code || scan.code2
    )
    const normalizedCode = normalizeScanCode(
      scan.normalized_code || scan.code || scan.scanned_code || scan.raw || scan.code2
    )
    const scanStatus = String(scan.scan_status || '').trim()

    if (!scannedCode || !normalizedCode || !INV_SCAN_STATUSES.has(scanStatus)) {
      throw new Error(`Datos de escaneo inválidos en posición ${index + 1}`)
    }

    return {
      ...scan,
      scanned_code: scannedCode,
      normalized_code: normalizedCode,
      scan_status: scanStatus,
      code2: normalizeOptionalText(scan.code2),
      sku: normalizeOptionalText(scan.sku),
      product_name: normalizeOptionalText(scan.product_name),
      cell_no: normalizeOptionalText(scan.cell_no),
      group_assignment: normalizeOptionalText(scan.group_assignment) || 'auto',
      scanned_at: scan.scanned_at || fallbackAt,
      was_swapped: Boolean(scan.was_swapped),
    }
  })
}

// Postgres admite 65535 parametros por sentencia: se inserta por tandas.
const SCAN_INSERT_CHUNK = 1000

export async function insertInventoryScanRows(client, { sessionId, tenantId, operatorId, rows, fallbackAt }) {
  for (let start = 0; start < rows.length; start += SCAN_INSERT_CHUNK) {
    await insertScanChunk(client, {
      sessionId, tenantId, operatorId, fallbackAt, rows: rows.slice(start, start + SCAN_INSERT_CHUNK),
    })
  }
}

async function insertScanChunk(client, { sessionId, tenantId, operatorId, rows, fallbackAt }) {
  const COLS = 13
  const values = rows.map((_, i) => {
    const b = i * COLS
    return `(${Array.from({ length: COLS }, (_, k) => `$${b + k + 1}`).join(',')})`
  }).join(',')
  const params = rows.flatMap(s => [
    sessionId, tenantId, s.scanned_code, s.normalized_code, s.code2 || null,
    s.was_swapped || false, s.scan_status, s.sku || null,
    s.product_name || null, s.cell_no || null, s.group_assignment || 'auto',
    s.scanned_at || fallbackAt, operatorId || null,
  ])
  await client.query(
    `INSERT INTO inv_scans
       (session_id, tenant_id, scanned_code, normalized_code, code2, was_swapped,
        scan_status, sku, product_name, cell_no, group_assignment, scanned_at, operator_id)
     VALUES ${values}`,
    params
  )
}

export async function recordInventoryContribution(client, { sessionId, tenantId, operatorId, scansAdded, firstScanAt, lastScanAt, activeSeconds }) {
  const seqRes = await client.query(
    'SELECT COALESCE(MAX(sequence), 0) + 1 AS n FROM inv_session_contributions WHERE session_id = $1 AND tenant_id = $2',
    [sessionId, tenantId]
  )
  await client.query(
    `INSERT INTO inv_session_contributions
       (tenant_id, session_id, operator_id, sequence, scans_added, first_scan_at, last_scan_at, active_seconds)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [tenantId, sessionId, operatorId || null, seqRes.rows[0].n, scansAdded, firstScanAt, lastScanAt, activeSeconds]
  )
  return seqRes.rows[0].n
}
