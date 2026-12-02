import { describe, it, expect } from 'vitest'
import { withBareSalida } from './salidaDate'
import { cellToText } from '../../../core/import/parseSheet'

describe('withBareSalida', () => {
  it('turns an Excel date serial (read as "AAAA-MM-DD 00:00") into the bare date', () => {
    const text = cellToText(46357, 'fecha_salida').text
    expect(text).toBe('2026-12-01 00:00')
    expect(withBareSalida({ rows: [{ row: 2, fecha_salida: text }] }).rows[0].fecha_salida).toBe('2026-12-01')
  })

  it('drops any time part of a valid date', () => {
    const { rows } = withBareSalida({ rows: [{ row: 1, fecha_salida: '2026-12-01 18:30' }] })
    expect(rows[0].fecha_salida).toBe('2026-12-01')
  })

  it('leaves bare dates, invalid text and other columns untouched', () => {
    const rows = [
      { row: 1, fecha_salida: '2026-12-01', fecha_hora: '2026-12-01 10:00' },
      { row: 2, fecha_salida: '01/12/2026' },
      { row: 3, fecha_salida: '' },
      { row: 4, fecha_salida: '2026-13-45 10:00' },
    ]
    expect(withBareSalida({ rows }).rows).toEqual(rows)
  })

  it('does not mutate the payload and keeps the other keys', () => {
    const payload = Object.freeze({ file_name: 'a.xlsx', rows: Object.freeze([Object.freeze({ row: 1, fecha_salida: '2026-12-01 00:00' })]) })
    const next = withBareSalida(payload)
    expect(next).not.toBe(payload)
    expect(next.file_name).toBe('a.xlsx')
    expect(payload.rows[0].fecha_salida).toBe('2026-12-01 00:00')
  })
})

it('preserves an invalid clock for server validation', () => {
  const rows = [{ fecha_salida: '2026-12-01 25:00' }, { fecha_salida: '2026-12-01 12:60' }]
  expect(withBareSalida({ rows }).rows).toEqual(rows)
})

it('displays the stored calendar day for an imported folio in Mexico', async () => {
  const { formatFolioSalida } = await import('./salidaDate')
  const { setTimezone, getTimezone } = await import('../../../core/utils/dateFormat')
  const previous = getTimezone()
  setTimezone('America/Mexico_City')
  try {
    expect(formatFolioSalida({ fecha_salida: '2026-12-01T00:00:00.000Z', import_batch_id: 'batch' })).toBe('01/12/2026')
  } finally {
    setTimezone(previous)
  }
})
