import { localDay } from '../../../shared/import/importCore.js'
import { importRowsError } from '../../../shared/import/importRequest.js'
import { hasValidationMode, lookupKey, parseRecepcionImportRow, RECEPCION_CELL_LIMITS } from './recepcionImportRows.js'

const OPERATORS_SQL = `SELECT id, email, nombre_completo FROM usuarios
  WHERE tenant_id = $1 AND estado = 'ACTIVO' AND lower(email) = ANY($2::text[])`

const ORDERS_SQL = `SELECT id, folio, inbound_order_no, estado, validation_config->>'mode' AS mode
  FROM inbound_orders
  WHERE tenant_id = $1
    AND (lower(trim(folio)) = ANY($2::text[]) OR lower(trim(inbound_order_no)) = ANY($2::text[]))`

function normalizedCodeSql(column) {
  return `REGEXP_REPLACE(
    UPPER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(${column}, ''), '／', '/'), '－', '-'), '‒', '-'), '–', '-'), '—', '-'), '―', '-')),
    '[^A-Z0-9_\\-/]', '', 'g'
  )`
}

const LINE_CODE_SQL = normalizedCodeSql('custom_box_barcode')
const PENDING_LINES_SQL = `SELECT id, order_id, custom_box_barcode, sku, ${LINE_CODE_SQL} AS normalized_code
  FROM inbound_lines
  WHERE tenant_id = $1 AND order_id = ANY($2::uuid[]) AND estado_validacion = 'pendiente'
    AND ${LINE_CODE_SQL} = ANY($3::text[])
  ORDER BY created_at, id`

const EXISTING_SCANS_SQL = `SELECT DISTINCT requested.code, to_char(requested.day, 'YYYY-MM-DD') AS day
  FROM unnest($2::text[], $3::date[]) AS requested(code, day)
  JOIN inbound_scan_events AS e
    ON e.scanned_at >= (requested.day::timestamp AT TIME ZONE $4)
    AND e.scanned_at < ((requested.day + 1)::timestamp AT TIME ZONE $4)
    AND ${normalizedCodeSql('e.codigo_escaneado')} = requested.code
  WHERE e.tenant_id = $1 AND e.resultado = 'correcto'`

const PLAN_LIMIT_SQL = `SELECT p.recepcion_limit AS lim FROM tenants t
  LEFT JOIN plans p ON t.current_plan_id = p.id
  WHERE t.id = $1`

const MONTH_COUNT_SQL = `SELECT COUNT(*) AS count FROM inbound_orders
  WHERE tenant_id = $1
    AND created_at >= ($2::date::timestamp AT TIME ZONE $3)
    AND created_at < (($2::date + interval '1 month') AT TIME ZONE $3)`

export const recepcionImportMonth = (instant, tz) => `${localDay(instant, tz).slice(0, 7)}-01`

const unique = (values) => [...new Set(values.filter(Boolean))]

function append(map, key, value) {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(value)
}

async function loadOrders(runQuery, tenantId, parsed) {
  const keys = new Set(parsed.map((row) => row.orderKey).filter(Boolean))
  const orders = new Map()
  if (keys.size === 0) return orders

  const result = await runQuery(ORDERS_SQL, [tenantId, [...keys]])
  for (const { id, estado, mode, folio, inbound_order_no } of result.rows) {
    const order = { id, estado, mode, lines: new Map() }
    for (const key of unique([lookupKey(folio), lookupKey(inbound_order_no)])) {
      if (keys.has(key)) append(orders, key, order)
    }
  }

  const eligible = new Map()
  const codes = new Set()
  for (const row of parsed) {
    const matches = orders.get(row.orderKey)
    if (matches?.length !== 1 || row.variants.length === 0) continue
    const [order] = matches
    if (order.estado === 'cancelado' || !hasValidationMode(order.mode)) continue
    eligible.set(order.id, order)
    for (const code of row.variants) codes.add(code)
  }

  if (eligible.size) {
    const lines = await runQuery(PENDING_LINES_SQL, [tenantId, [...eligible.keys()], [...codes]])
    for (const line of lines.rows) {
      append(eligible.get(line.order_id).lines, line.normalized_code, {
        id: line.id, code: line.custom_box_barcode.trim(), sku: line.sku,
      })
    }
  }
  return orders
}

async function loadExistingScans(runQuery, tenantId, parsed, tz) {
  const requested = new Map()
  for (const { variants, day } of parsed) {
    if (!day) continue
    for (const code of variants) requested.set(JSON.stringify([code, day]), { code, day })
  }

  const existingScans = new Map()
  if (requested.size) {
    const pairs = [...requested.values()]
    const scans = await runQuery(EXISTING_SCANS_SQL, [
      tenantId, pairs.map(({ code }) => code), pairs.map(({ day }) => day), tz,
    ])
    for (const { code, day } of scans.rows) {
      if (!existingScans.has(code)) existingScans.set(code, new Set())
      existingScans.get(code).add(day)
    }
  }
  return existingScans
}

async function loadPlanUsage(runQuery, tenantId, tz, now) {
  const { rows } = await runQuery(PLAN_LIMIT_SQL, [tenantId])
  const limit = rows[0]?.lim ?? null
  if (limit === null) return { limit, used: 0 }
  const usage = await runQuery(MONTH_COUNT_SQL, [tenantId, recepcionImportMonth(now, tz), tz])
  return { limit, used: parseInt(usage.rows[0]?.count ?? 0, 10) }
}

/** Lecturas del tenant para planear la importacion. runQuery devuelve { rows }. */
export async function loadRecepcionImportLookups(runQuery, tenantId, rows, tz, now = new Date(), { countQuota = true } = {}) {
  const error = importRowsError(rows, RECEPCION_CELL_LIMITS)
  if (error) return { error }

  const parsed = rows.map((row) => parseRecepcionImportRow(row, tz))
  const emails = unique(parsed.map((row) => row.email))
  const users = emails.length ? await runQuery(OPERATORS_SQL, [tenantId, emails]) : { rows: [] }
  const orders = await loadOrders(runQuery, tenantId, parsed)
  const existingScans = await loadExistingScans(runQuery, tenantId, parsed, tz)
  const planUsage = countQuota ? await loadPlanUsage(runQuery, tenantId, tz, now) : undefined
  const operators = new Map(users.rows.map((user) => [
    lookupKey(user.email), { id: user.id, name: user.nombre_completo },
  ]))
  return { operators, orders, existingScans, planUsage }
}
