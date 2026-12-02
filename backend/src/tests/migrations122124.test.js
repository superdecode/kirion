import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

const read = (name) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8')
// Quita los comentarios: el encabezado cita comandos de ejemplo.
const sqlOnly = (text) => text.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')

const CASES = [
  { file: '122_import_recepcion.sql', version: '122', modulo: 'recepcion', parent: 'inbound_orders', children: ['inbound_lines', 'inbound_scan_events'] },
  { file: '123_import_surtido.sql', version: '123', modulo: 'surtido', parent: 'pick_sessions', children: ['pick_events'] },
  { file: '124_import_despacho.sql', version: '124', modulo: 'despacho', parent: 'dispatch_folios', children: ['dispatch_folio_orders', 'dispatch_order_scans'] },
]

describe.each(CASES)('migration $version ($modulo): columns only', ({ file, version, modulo, parent, children }) => {
  const text = read(file)
  const sql = sqlOnly(text)

  it('marks the parent table with a foreign key and a reference', () => {
    expect(sql).toContain(`ALTER TABLE ${parent} ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES import_batches(id);`)
    expect(sql).toContain(`ALTER TABLE ${parent} ADD COLUMN IF NOT EXISTS import_reference TEXT;`)
  })

  it('marks the large child tables without a foreign key', () => {
    for (const table of children) {
      expect(sql).toContain(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS import_batch_id UUID;`)
    }
  })

  it('sets a lock timeout and records itself in schema_migrations', () => {
    expect(sql).toContain("SET LOCAL lock_timeout = '5s'")
    expect(sql).toContain(`VALUES ('${version}', 'import_${modulo}')`)
    expect(sql).toContain('ON CONFLICT (version) DO NOTHING')
  })

  it('creates no index and touches nothing else', () => {
    expect(sql).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX/i)
    expect(sql).not.toMatch(/CREATE TABLE/i)
    expect(sql).not.toMatch(/\b(DROP|UPDATE|DELETE|TRUNCATE)\b/i)
    const altered = [...sql.matchAll(/ALTER TABLE (\w+)/g)].map((m) => m[1])
    expect([...new Set(altered)].sort()).toEqual([parent, ...children].sort())
  })

  it('gives the exact command and warns the runner applies every pending file', () => {
    expect(text).toContain(`MIGRATION_FILES=${file} npm run db:migrate`)
    expect(text).toMatch(/aplica TODOS los archivos pendientes/)
  })
})
