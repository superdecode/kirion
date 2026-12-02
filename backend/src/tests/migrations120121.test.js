import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

const read = (name) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8')
// Quita los comentarios: el encabezado cita sentencias de ejemplo.
const sqlOnly = (text) => text.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')

describe('migration 120 (columns only)', () => {
  const text = read('120_import_dropscan.sql')
  const sql = sqlOnly(text)

  it('adds the import columns to tarimas and guias with IF NOT EXISTS', () => {
    expect(sql).toMatch(/ALTER TABLE tarimas ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES import_batches\(id\)/)
    expect(sql).toMatch(/ALTER TABLE tarimas ADD COLUMN IF NOT EXISTS import_reference TEXT/)
    expect(sql).toMatch(/ALTER TABLE guias\s+ADD COLUMN IF NOT EXISTS import_batch_id UUID/)
  })

  it('sets a lock timeout and records itself in schema_migrations', () => {
    expect(sql).toContain("SET LOCAL lock_timeout = '5s'")
    expect(sql).toMatch(/INSERT INTO schema_migrations \(version, description\)\s+VALUES \('120', 'import_dropscan'\)\s+ON CONFLICT \(version\) DO NOTHING/)
  })

  it('creates no index and touches no other table', () => {
    expect(sql).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX/i)
    const altered = [...sql.matchAll(/ALTER TABLE (\w+)/g)].map((m) => m[1])
    expect([...new Set(altered)].sort()).toEqual(['guias', 'tarimas'])
    expect(sql).not.toMatch(/\b(DROP|UPDATE|DELETE|TRUNCATE)\b/i)
    expect(sql).not.toMatch(/CREATE TABLE/i)
  })

  it('documents the deployment order', () => {
    expect(text).toMatch(/ORDEN DE DESPLIEGUE/)
  })

  it('warns the runner applies every pending file and gives the exact command', () => {
    expect(text).toMatch(/aplica TODOS los archivos pendientes/)
    expect(text).toContain('MIGRATION_FILES=120_import_dropscan.sql npm run db:migrate')
  })
})

describe('migration 121 (indexes)', () => {
  const text = read('121_import_dropscan_indexes.sql')
  const sql = sqlOnly(text)

  it('holds plain CREATE INDEX IF NOT EXISTS and documents the CONCURRENTLY procedure', () => {
    for (const index of ['idx_tarimas_import_batch', 'idx_guias_tenant_codigo']) {
      expect(sql).toContain(`CREATE INDEX IF NOT EXISTS ${index}`)
      expect(text).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index}`)
    }
    expect(text).toMatch(/indisvalid/)
    expect(text).toMatch(/ORDEN DE DESPLIEGUE/)
  })

  it('is optional, names the existing index and gives the exact runner command', () => {
    expect(text).toMatch(/OPCIONAL/)
    expect(text).toContain('idx_guias_codigo')
    expect(text).toMatch(/aplica TODOS los archivos pendientes/)
    expect(text).toContain('MIGRATION_FILES=121_import_dropscan_indexes.sql npm run db:migrate')
    expect(text).toMatch(/CONCURRENTLY a mano fuera de horario/)
  })

  it('is scoped by tenant and registers itself', () => {
    expect(sql).toContain('ON tarimas(tenant_id, import_batch_id)')
    expect(sql).toContain('ON guias(tenant_id, codigo_guia)')
    expect(sql).toMatch(/VALUES \('121', 'import_dropscan_indexes'\)\s+ON CONFLICT \(version\) DO NOTHING/)
    expect(sql).not.toMatch(/ALTER TABLE/i)
  })
})
