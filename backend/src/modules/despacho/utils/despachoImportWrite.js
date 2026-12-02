import { lockDespachoWrites } from './despachoWriteLock.js'
import { insertFolioWithNumero } from './folioNumero.js'
import { FOLIO_ORDERS_PROGRESS_SQL, UNASSIGNED_ORDER_NO } from './folioOrders.js'
import { findExistingScans, findInactiveImportActors, findOrderConflictMap, findPlanUsage } from './despachoImportData.js'
import { orderConflictCode, existingScanCode } from './despachoImportChecks.js'

/**
 * Escritura de un folio importado: queda CERRADO (como uno capturado y cerrado), con las
 * fechas originales de cada escaneo. fecha_salida es la del archivo; created_at y
 * updated_at son el momento de la importacion. dispatch_order_scans.validated_at es
 * timestamptz: se escribe el instante exacto.
 *
 * bultos_esperados de cada orden = cajas importadas de esa orden (el archivo no trae la
 * hoja de salidas): la regla de estado de la captura la marca completa y el detalle del
 * folio muestra 100% y N/N. El destinatario queda vacio.
 */

const INSERT_BATCH_SQL = `INSERT INTO import_batches
    (tenant_id, modulo, file_name, total_rows, rejected_count, imported_by)
  VALUES ($1,'despacho',$2,$3,$3,$4)
  RETURNING id`

// Estado final del cierre: cerrado, con la fecha de salida del archivo, validar_etiquetado
// como la captura (true) y validar_por_tarimas solo si el archivo trae tarima_ref.
const INSERT_FOLIO_SQL = `INSERT INTO dispatch_folios
    (folio_numero, tenant_id, estado, conductor_id, unidad_id, operador_id, fecha_salida, notas, tipo, destino,
     validar_etiquetado, validar_por_tarimas, import_batch_id, import_reference)
  VALUES ($1,$2,'cerrado',$3,$4,$5,$6::timestamptz,NULL,$7,$8,true,$9,$10,$11)
  RETURNING id, folio_numero`

// Los contadores cambian en la misma transaccion que el folio: siempre cuadran.
const COUNT_SQL = `UPDATE import_batches
  SET created_count = created_count + $3, rejected_count = rejected_count - $3
  WHERE id = $1 AND tenant_id = $2`

// El lote nace con todas las filas como omitidas.
export async function createDespachoBatch(client, { tenantId, fileName, totalRows, importedBy }) {
  const result = await client.query(INSERT_BATCH_SQL, [tenantId, fileName, totalRows, importedBy])
  return result.rows[0].id
}

const orderKey = (order) => order.orderNo ?? UNASSIGNED_ORDER_NO
const orderNotes = (order) => (order.orderNo === null ? JSON.stringify({ forced_no_order: true }) : null)

function insertOrdersSql(count) {
  const rows = Array.from({ length: count }, (_, i) => `($1,$2,$${4 + i * 3},$${5 + i * 3},$${6 + i * 3},0,$3)`)
  return `INSERT INTO dispatch_folio_orders
    (tenant_id, folio_id, outbound_order_no, notas, bultos_esperados, bultos, import_batch_id)
  VALUES ${rows.join(',')}
  RETURNING id, outbound_order_no`
}

function insertScansSql(count) {
  const rows = Array.from({ length: count }, (_, i) => {
    const p = (n) => `$${4 + i * 6 + n}`
    return `($1,$2,${p(0)},${p(1)},${p(2)},${p(3)},${p(4)},${p(5)}::timestamptz,$3,clock_timestamp())`
  })
  return `INSERT INTO dispatch_order_scans
    (tenant_id, folio_id, folio_order_id, codigo_caja, tarima_ref, matched_order_no, validated_by, validated_at,
     import_batch_id, created_at)
  VALUES ${rows.join(',')}`
}

const byCapture = (a, b) => a.scannedAt.localeCompare(b.scannedAt) || (a.row - b.row)

function scanParams(record, orderIds) {
  const scans = record.orders.flatMap((order) => order.scans.map((scan) => ({ ...scan, order })))
  return [...scans].sort(byCapture).flatMap((scan) => [
    orderIds.get(orderKey(scan.order)), scan.code, scan.tarimaRef,
    // Como la captura: por_destino guarda la orden en el escaneo; por_orden solo en su orden de folio.
    record.tipo === 'por_destino' ? scan.order.orderNo : null,
    scan.operatorId, scan.scannedAt,
  ])
}

async function insertOrders(client, { tenantId, batchId, folioId, record }) {
  const params = [tenantId, folioId, batchId, ...record.orders.flatMap((order) => [orderKey(order), orderNotes(order), order.scans.length])]
  const result = await client.query(insertOrdersSql(record.orders.length), params)
  return new Map(result.rows.map((row) => [row.outbound_order_no, row.id]))
}

// Errores de lo que cambio desde la vista previa: ordenes y cajas, con la fila de cada una.
async function revalidate(run, { tenantId, tz, record }) {
  const realOrders = record.orders.filter((order) => order.orderNo !== null)
  const conflicts = await findOrderConflictMap(run, tenantId, realOrders.map((order) => order.orderNo))
  const orderErrors = realOrders.flatMap((order) => {
    const code = orderConflictCode(conflicts, order.orderNo, record.tipo)
    return code ? order.scans.map((scan) => ({ row: scan.row, field: 'orden_salida', code })) : []
  })
  const scans = record.orders.flatMap((order) => order.scans.map((scan) => ({ scan, orderNo: order.orderNo })))
  const actorErrors = await findInactiveImportActors(run, tenantId, record, scans)
  const existing = await findExistingScans(run, tenantId, scans.map(({ scan }) => scan.code))
  const boxErrors = scans.flatMap(({ scan, orderNo }) => {
    const code = existingScanCode(existing.get(scan.code) || [], { scannedAt: new Date(scan.scannedAt), orderNo }, tz)
    return code ? [{ row: scan.row, field: 'codigo_caja', code }] : []
  })
  return [...orderErrors, ...actorErrors, ...boxErrors].sort((a, b) => a.row - b.row)
}

/**
 * Escribe un folio. Debe correr dentro de su propia transaccion.
 *
 * @returns {Promise<{planLimit: object} | {errors: object[]} | {folio: {id: string, folio_numero: string}, boxes: number, orders: number}>}
 *   planLimit y errors no escriben nada.
 */
export async function writeFolio(client, { tenantId, batchId, tz, reference, record, isOutOfTime = () => false }) {
  const run = (sql, params) => client.query(sql, params)
  await lockDespachoWrites(client, tenantId)
  if (isOutOfTime()) return { notProcessed: true }
  const usage = await findPlanUsage(run, tenantId)
  if (usage.limit !== null && usage.used >= usage.limit) return { planLimit: usage }
  const errors = await revalidate(run, { tenantId, tz, record })
  if (errors.length > 0) return { errors }

  if (isOutOfTime()) return { notProcessed: true }
  const folio = await insertFolioWithNumero(client, {
    tenantId, tz, sql: INSERT_FOLIO_SQL,
    values: [
      tenantId, record.conductorId, record.unidadId, record.operatorId, record.fechaSalida,
      record.tipo, record.destino, record.validarPorTarimas, batchId, reference,
    ],
  })
  const orderIds = await insertOrders(client, { tenantId, batchId, folioId: folio.id, record })
  await client.query(insertScansSql(record.boxCount), [tenantId, folio.id, batchId, ...scanParams(record, orderIds)])
  await client.query(FOLIO_ORDERS_PROGRESS_SQL, [folio.id, tenantId])
  await client.query(COUNT_SQL, [batchId, tenantId, record.boxCount])
  return { folio, boxes: record.boxCount, orders: record.orders.length }
}
