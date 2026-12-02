import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

const read = (name) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8')
// Quita los comentarios: el encabezado cita sentencias de ejemplo.
const sqlOnly = (text) => text.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')

describe('migration 125 (despacho import indexes)', () => {
  const text = read('125_import_despacho_indexes.sql')
  const sql = sqlOnly(text)

  it('holds plain CREATE INDEX IF NOT EXISTS and documents the CONCURRENTLY procedure', () => {
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_dispatch_folios_import_batch')
    expect(text).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_dispatch_folios_import_batch')
    expect(text).toMatch(/indisvalid/)
    expect(text).toMatch(/ORDEN DE DESPLIEGUE/)
  })

  it('is optional, requires 124 and gives the exact runner command', () => {
    expect(text).toMatch(/OPCIONAL/)
    expect(text).toContain('124_import_despacho.sql')
    expect(text).toMatch(/aplica TODOS los archivos pendientes/)
    expect(text).toContain('MIGRATION_FILES=125_import_despacho_indexes.sql npm run db:migrate')
    expect(text).toMatch(/CONCURRENTLY a mano fuera de horario/)
  })

  it('is scoped by tenant, partial on imported rows, and registers itself', () => {
    expect(sql).toContain('ON dispatch_folios(tenant_id, import_batch_id)')
    expect(sql).toContain('WHERE import_batch_id IS NOT NULL')
    expect(sql).toMatch(/VALUES \('125', 'import_despacho_indexes'\)\s+ON CONFLICT \(version\) DO NOTHING/)
    expect(sql).not.toMatch(/ALTER TABLE|CREATE TABLE|\b(DROP|UPDATE|DELETE|TRUNCATE)\b/i)
  })
})
