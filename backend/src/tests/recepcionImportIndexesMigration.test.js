import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

const migration = '127_import_recepcion_indexes.sql'
const text = readFileSync(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8')
const sql = text.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
const tables = ['inbound_orders', 'inbound_lines', 'inbound_scan_events']

describe('migration 127 (recepcion import indexes)', () => {
  it('creates partial indexes by tenant and batch and documents the matching concurrent statements', () => {
    for (const table of tables) {
      const index = `idx_${table}_import_batch`
      const definition = `ON ${table}(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL;`
      expect(sql).toContain(`CREATE INDEX IF NOT EXISTS ${index}\n  ${definition}`)
      expect(text).toContain(`-- CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index}\n--   ${definition}`)
    }
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/i)
    expect(text).toContain('autocommit')
    expect(text).toContain('indisvalid = true en pg_index')
    expect(text).toContain('DROP INDEX CONCURRENTLY')
  })

  it('is optional, requires 122 and gives the deployment order and exact runner command', () => {
    expect(text).toContain('OPCIONAL')
    expect(text).toContain('122_import_recepcion.sql')
    expect(text).toContain('ORDEN DE DESPLIEGUE')
    expect(text).toContain('aplica TODOS los archivos pendientes')
    expect(text).toContain(`MIGRATION_FILES=${migration} npm run db:migrate`)
    expect(text).toContain('CONCURRENTLY a mano fuera de horario')
  })

  it('registers itself without altering tables or imported data', () => {
    expect(sql).toMatch(/INSERT INTO schema_migrations \(version, description\)\s+VALUES \('127', 'import_recepcion_indexes'\)\s+ON CONFLICT \(version\) DO NOTHING;/)
    expect(sql).not.toMatch(/ALTER TABLE|CREATE TABLE|\b(DROP|UPDATE|DELETE|TRUNCATE)\b/i)
  })
})
