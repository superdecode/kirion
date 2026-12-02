import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

const read = (name) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8')
// Quita los comentarios: el encabezado cita sentencias de ejemplo.
const sqlOnly = (text) => text.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')

describe('migrations 117 and 118 lock behaviour', () => {
  it('117 creates no index while altering inv_sessions in its transaction', () => {
    const sql = sqlOnly(read('117_import_batches.sql'))
    expect(sql).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX/i)
    expect(sql).toMatch(/ALTER TABLE inv_sessions ADD COLUMN IF NOT EXISTS import_batch_id/)
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS import_batches/)
  })

  it('118 holds every import index and documents the CONCURRENTLY procedure', () => {
    const text = read('118_inv_scans_normalized_code_index.sql')
    for (const index of ['idx_inv_sessions_import_batch', 'idx_import_batches_tenant', 'idx_inv_scans_tenant_code2']) {
      expect(sqlOnly(text)).toContain(`CREATE INDEX IF NOT EXISTS ${index}`)
      expect(text).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index}`)
    }
    expect(text).toMatch(/ORDEN DE DESPLIEGUE/)
  })
})
