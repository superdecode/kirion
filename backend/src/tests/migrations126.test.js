import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

const read = (name) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8')
const sqlOnly = (text) => text.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')

describe('migration 126 (surtido import indexes)', () => {
  const text = read('126_import_surtido_indexes.sql')
  const sql = sqlOnly(text)

  it('holds plain CREATE INDEX IF NOT EXISTS and documents the CONCURRENTLY procedure', () => {
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_pick_events_import_session')
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_pick_sessions_import_batch')
    expect(text).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pick_events_import_session')
    expect(text).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pick_sessions_import_batch')
    expect(text).toMatch(/indisvalid/)
    expect(text).toMatch(/ORDEN DE DESPLIEGUE/)
  })

  it('is optional, requires 123 and gives the exact runner command', () => {
    expect(text).toMatch(/OPCIONAL/)
    expect(text).toContain('123_import_surtido.sql')
    expect(text).toMatch(/aplica TODOS los archivos pendientes/)
    expect(text).toContain('MIGRATION_FILES=126_import_surtido_indexes.sql npm run db:migrate')
    expect(text).toMatch(/CONCURRENTLY a mano fuera de horario/)
    expect(text).toMatch(/pick_events \(190 MB\)/)
  })

  it('is partial on imported rows, scoped, and registers itself without touching data', () => {
    expect(sql).toContain('ON pick_events(session_id) WHERE import_batch_id IS NOT NULL')
    expect(sql).toContain('ON pick_sessions(tenant_id, import_batch_id) WHERE import_batch_id IS NOT NULL')
    expect(sql).toMatch(/VALUES \('126', 'import_surtido_indexes'\)\s+ON CONFLICT \(version\) DO NOTHING/)
    expect(sql).not.toMatch(/ALTER TABLE|CREATE TABLE|\b(DROP|UPDATE|DELETE|TRUNCATE)\b/i)
  })
})
