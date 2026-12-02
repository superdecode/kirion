import { insertTarimaWithCode } from './tarimaInsert.js'
import { findRegisteredCodes, findPlanUsage } from './dropscanImportData.js'
import { tenantLockKey } from '../../../shared/utils/tenantLock.js'

/**
 * Escritura de una tarima importada: FINALIZADA, con fechas originales y sin
 * sesion de escaneo. Los TIMESTAMP sin zona guardan hora UTC (como la captura con
 * CURRENT_TIMESTAMP), por eso cada instante se convierte con AT TIME ZONE 'UTC'.
 */

const NAME_LIMIT = 100 // guias.usuario_operador es VARCHAR(100)
const UTC_TIMESTAMP = (param) => `$${param}::timestamptz AT TIME ZONE 'UTC'`

const INSERT_BATCH_SQL = `INSERT INTO import_batches
    (tenant_id, modulo, file_name, total_rows, rejected_count, imported_by)
  VALUES ($1,'dropscan',$2,$3,$3,$4)
  RETURNING id`

const INSERT_TARIMA_SQL = `INSERT INTO tarimas
    (codigo, empresa_id, canal_id, operador_id, estado, cantidad_guias, fecha_inicio, fecha_cierre,
     tiempo_armado_segundos, tenant_id, import_batch_id, import_reference)
  VALUES ($1,$2,$3,$4,'FINALIZADA',$5,${UTC_TIMESTAMP(6)},${UTC_TIMESTAMP(7)},$8,$9,$10,$11)
  RETURNING id, codigo`

// Los contadores cambian en la misma transaccion que la tarima: siempre cuadran.
const COUNT_SQL = `UPDATE import_batches
  SET created_count = created_count + $3, rejected_count = rejected_count - $3
  WHERE id = $1 AND tenant_id = $2`

// El lote nace con todas las filas como omitidas.
export async function createDropscanBatch(client, { tenantId, fileName, totalRows, importedBy }) {
  const result = await client.query(INSERT_BATCH_SQL, [tenantId, fileName, totalRows, importedBy])
  return result.rows[0].id
}

function insertGuiasSql(count) {
  const rows = Array.from({ length: count }, (_, i) => {
    const p = (n) => i * 9 + n
    return `($${p(1)},$${p(2)},$${p(3)},$${p(4)},$${p(5)},$${p(6)},$${p(7)},${UTC_TIMESTAMP(p(8))},$${p(9)})`
  })
  return `INSERT INTO guias
    (codigo_guia, tarima_id, posicion, operador_id, usuario_operador, tenant_id, peso_kg, timestamp_escaneo, import_batch_id)
  VALUES ${rows.join(',')}`
}

function insertGuias(client, { tenantId, batchId, record, tarimaId, guias }) {
  const name = (record.operatorName || '').slice(0, NAME_LIMIT) || null
  const params = guias.flatMap((guia, index) => [
    guia.code, tarimaId, index + 1, record.operatorId, name, tenantId, guia.peso, guia.scannedAt, batchId,
  ])
  return client.query(insertGuiasSql(guias.length), params)
}

const seconds = (from, to) => Math.max(0, Math.round((new Date(to) - new Date(from)) / 1000))

/**
 * Escribe una tarima. Debe correr dentro de su propia transaccion.
 *
 * @param {object} args
 * @param {string[]} args.checkCodes codigos a revalidar tras tomar el lock
 * @returns {Promise<{duplicates: string[]} | {planLimit: object} | {tarimaCode: string}>}
 *   duplicates y planLimit no escriben nada.
 */
export async function writeTarima(client, { tenantId, batchId, reference, record, guias, checkCodes }) {
  const run = (sql, params) => client.query(sql, params)
  // La captura no usa lock (solo reintenta ante el indice unico); este serializa importaciones.
  await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [tenantLockKey(tenantId, 'dropscan-tarima')])
  // Despues del lock: ve lo confirmado por tarimas y peticiones anteriores.
  const registered = await findRegisteredCodes(run, tenantId, checkCodes)
  if (registered.size > 0) return { duplicates: [...registered] }
  const usage = await findPlanUsage(run, tenantId)
  if (usage.limit !== null && usage.used >= usage.limit) return { planLimit: usage }

  const first = guias[0].scannedAt
  const last = guias[guias.length - 1].scannedAt
  const tarima = await insertTarimaWithCode(client, tenantId, INSERT_TARIMA_SQL, [
    record.empresaId, record.canalId, record.operatorId, guias.length, first, last,
    seconds(first, last), tenantId, batchId, reference,
  ])
  await insertGuias(client, { tenantId, batchId, record, tarimaId: tarima.id, guias })
  await client.query(COUNT_SQL, [batchId, tenantId, guias.length])
  return { tarimaCode: tarima.codigo }
}
