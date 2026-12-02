import { describe, it, expect } from 'vitest'
import { importRowsError } from '../shared/import/importRequest.js'

const limits = { codigo: 255, notas: 1000 }
const row = (extra) => ({ row: 2, codigo: 'A', ...extra })

describe('importRowsError cell caps', () => {
  it('accepts cells at the cap and rejects one character over with INVALID_ROWS', () => {
    expect(importRowsError([row({ codigo: 'x'.repeat(255) })], limits)).toBeNull()
    expect(importRowsError([row({ codigo: 'x'.repeat(256) })], limits)).toBe('INVALID_ROWS')
    expect(importRowsError([row({ notas: 'n'.repeat(1000) })], limits)).toBeNull()
    expect(importRowsError([row({ notas: 'n'.repeat(1001) })], limits)).toBe('INVALID_ROWS')
  })

  it('does not cap columns without a limit (the plan truncates sku and friends)', () => {
    expect(importRowsError([row({ sku: 's'.repeat(5000) })], limits)).toBeNull()
  })

  it('stays permissive without limits', () => {
    expect(importRowsError([row({ codigo: 'x'.repeat(5000) })])).toBeNull()
  })
})
