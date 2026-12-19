/**
 * Carga la meta del dia (total del equipo) desde la hoja "Dias" del Excel de bono de surtido.
 *   node scripts/import-day-goals.js <archivo.xlsx> <slug-del-tenant>            -> simulacion, no escribe
 *   node scripts/import-day-goals.js <archivo.xlsx> <slug-del-tenant> --apply    -> inserta
 * Solo agrega dias que aun no tienen meta; nunca pisa una meta ya capturada. Requiere la migracion 135 (columna nota).
 * Columnas de la hoja: Fecha, Ordenes programadas, Cajas programadas, Notas.
 */
import XLSX from 'xlsx'
import { getClient } from '../src/config/database.js'

const [file, slug] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const APPLY = process.argv.includes('--apply')
if (!file || !slug) { console.error('Uso: node scripts/import-day-goals.js <archivo.xlsx> <slug> [--apply]'); process.exit(1) }

/** dd/mm/yyyy (con o sin ceros) a YYYY-MM-DD; null si no es una fecha valida. */
export function parseDmy(text) {
  const m = String(text ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m) return null
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

const book = XLSX.readFile(file)
const sheet = book.SheetNames.find((n) => /^d.as/i.test(n))
if (!sheet) { console.error('No encontre la hoja de Dias'); process.exit(1) }
const rows = XLSX.utils.sheet_to_json(book.Sheets[sheet], { header: 1, raw: false, defval: '' }).slice(1)

const goals = []
const skipped = []
for (const r of rows) {
  if (!String(r[0]).trim()) continue
  const fecha = parseDmy(r[0])
  const obc = Number(String(r[1]).replace(/[^\d.]/g, ''))
  const cajas = Number(String(r[2]).replace(/[^\d.]/g, ''))
  if (!fecha || !Number.isInteger(obc) || !Number.isInteger(cajas) || obc <= 0 || cajas <= 0) { skipped.push(String(r[0])); continue }
  goals.push({ fecha, obc, cajas, nota: String(r[3] ?? '').trim().slice(0, 500) || null })
}

const client = await getClient()
try {
  const t = await client.query('SELECT id FROM tenants WHERE slug = $1', [slug])
  if (t.rows.length === 0) throw new Error(`Tenant ${slug} no existe`)
  const tenantId = t.rows[0].id
  const existing = new Set((await client.query('SELECT to_char(fecha, \'YYYY-MM-DD\') AS f FROM prod_day_goals WHERE tenant_id = $1', [tenantId])).rows.map((r) => r.f))
  const fresh = goals.filter((g) => !existing.has(g.fecha))
  console.log(`Hoja "${sheet}": ${goals.length} dias validos, ${skipped.length} omitidos (${skipped.slice(0, 5).join(', ')}), ${goals.length - fresh.length} ya tienen meta, ${fresh.length} por cargar`)
  console.log(`Rango: ${fresh[0]?.fecha} a ${fresh.at(-1)?.fecha}; con nota: ${fresh.filter((g) => g.nota).length}`)
  for (const g of fresh.slice(-3)) console.log(`  ${g.fecha}: ${g.obc} OBC, ${g.cajas} cajas, nota=${JSON.stringify(g.nota)}`)
  if (!APPLY) { console.log('Simulacion: no se escribio nada. Usa --apply.'); process.exit(0) }
  await client.query('BEGIN')
  for (const g of fresh) {
    await client.query(
      `INSERT INTO prod_day_goals (tenant_id, fecha, meta_obc, meta_cajas, nota, updated_by) VALUES ($1, $2, $3, $4, $5, 'importado del Excel de bono')
       ON CONFLICT (tenant_id, fecha) DO NOTHING`, [tenantId, g.fecha, g.obc, g.cajas, g.nota])
  }
  await client.query('COMMIT')
  console.log(`Cargados ${fresh.length} dias.`)
} catch (err) {
  await client.query('ROLLBACK').catch(() => {})
  console.error('Fallo:', err.message)
  process.exitCode = 1
} finally {
  client.release()
  process.exit(process.exitCode ?? 0)
}
