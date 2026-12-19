/**
 * Convierte los nombres de personas ya guardados a tipo titulo (ver src/shared/utils/nameCase.js).
 *   node scripts/normalize-names.js            -> solo muestra lo que cambiaria (no escribe)
 *   node scripts/normalize-names.js --apply    -> aplica en una sola transaccion
 * Guarda el mapa antiguo -> nuevo en name_normalization_backup para poder revertir.
 * Surtidores duplicados que solo difieren en mayusculas se unen en uno (el activo, o el de menor id).
 */
import { getClient } from '../src/config/database.js'
import { toTitleCase } from '../src/shared/utils/nameCase.js'

const APPLY = process.argv.includes('--apply')
// Conductores que son lineas o textos fijos, no personas.
const NOT_A_PERSON = /^(LINEA|NO APLICA|RECOLECCI)/i

/** [tabla, columna, columna id, filtro opcional]. */
const MASTERS = [
  ['usuarios', 'nombre_completo', 'id'],
  ['usuarios_internos', 'nombre', 'id'],
  ['pick_surtidores', 'nombre', 'id'],
  ['dispatch_conductores', 'nombre', 'id'],
  ['va_operadores', 'nombre', 'id'],
]
const COPIES = [
  ['pick_order_tracking', 'surtidor_nombre'],
  ['pick_order_tracking', 'validated_by'],
  ['pick_waves', 'surtidor_nombre'],
]

const skip = (table, value) => table === 'dispatch_conductores' && NOT_A_PERSON.test(String(value).trim())

async function plan(client) {
  const out = []
  for (const [table, col] of [...MASTERS.map(([t, c]) => [t, c]), ...COPIES]) {
    const { rows } = await client.query(`SELECT ${col} AS v, COUNT(*)::int AS n FROM ${table} WHERE ${col} IS NOT NULL AND ${col} <> '' GROUP BY 1`)
    const changes = rows.filter((r) => !skip(table, r.v) && toTitleCase(r.v) !== r.v).map((r) => ({ old: r.v, next: toTitleCase(r.v), n: r.n }))
    out.push({ table, col, changes })
  }
  return out
}

async function mergeSurtidores(client) {
  const { rows } = await client.query('SELECT id, tenant_id, nombre, activo FROM pick_surtidores ORDER BY tenant_id, id')
  const groups = new Map()
  for (const r of rows) {
    const k = `${r.tenant_id}|${toTitleCase(r.nombre)}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  const merges = []
  for (const list of groups.values()) {
    if (list.length < 2) continue
    const keep = [...list].sort((a, b) => Number(b.activo) - Number(a.activo) || a.id - b.id)[0]
    merges.push({ keep, drop: list.filter((r) => r.id !== keep.id) })
  }
  return merges
}

const client = await getClient()
try {
  const changes = await plan(client)
  const merges = await mergeSurtidores(client)
  for (const { table, col, changes: c } of changes) {
    console.log(`${table}.${col}: ${c.length} valores (${c.reduce((a, x) => a + x.n, 0)} filas)`)
    for (const x of c.slice(0, 5)) console.log(`   ${JSON.stringify(x.old)} -> ${JSON.stringify(x.next)} (${x.n})`)
  }
  for (const m of merges) console.log(`unir surtidor: conservar #${m.keep.id} ${m.keep.nombre}; quitar ${m.drop.map((d) => `#${d.id} ${d.nombre}`).join(', ')}`)
  if (!APPLY) { console.log('\nSimulacion: no se escribio nada. Usa --apply para aplicar.'); process.exit(0) }

  await client.query('BEGIN')
  await client.query(`CREATE TABLE IF NOT EXISTS name_normalization_backup (
    id BIGSERIAL PRIMARY KEY, table_name TEXT NOT NULL, column_name TEXT NOT NULL, old_value TEXT NOT NULL, new_value TEXT NOT NULL,
    rows_affected INT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  for (const m of merges) {
    const ids = m.drop.map((d) => d.id)
    await client.query('UPDATE pick_order_tracking SET surtidor_id = $1 WHERE surtidor_id = ANY($2::int[])', [m.keep.id, ids])
    await client.query('UPDATE pick_waves SET surtidor_id = $1 WHERE surtidor_id = ANY($2::int[])', [m.keep.id, ids])
    await client.query('DELETE FROM pick_surtidores WHERE id = ANY($1::int[])', [ids])
    await client.query(`INSERT INTO name_normalization_backup (table_name, column_name, old_value, new_value, rows_affected)
      SELECT 'pick_surtidores(merged)', 'id', $1, $2, $3`, [ids.join(','), String(m.keep.id), ids.length])
  }
  for (const { table, col, changes: c } of changes) {
    for (const x of c) {
      const res = await client.query(`UPDATE ${table} SET ${col} = $2 WHERE ${col} = $1`, [x.old, x.next])
      await client.query('INSERT INTO name_normalization_backup (table_name, column_name, old_value, new_value, rows_affected) VALUES ($1,$2,$3,$4,$5)', [table, col, x.old, x.next, res.rowCount])
    }
  }
  await client.query('COMMIT')
  console.log('\nAplicado.')
} catch (err) {
  await client.query('ROLLBACK').catch(() => {})
  console.error('Fallo, se revirtio todo:', err.message)
  process.exitCode = 1
} finally {
  client.release()
  process.exit(process.exitCode ?? 0)
}
