import { describe, expect, it } from 'vitest'
import { buildOrderListParams, rangeForImported } from './orderListFilters'

const dates = Object.freeze({ fechaDesde: '2026-11-01', fechaHasta: '2026-12-01' })
const filters = {
  q: 'Lote 7',
  estados: ['completo'],
  clientes: ['Cliente A', 'Cliente B'],
  page: 2,
  pageSize: 50,
}

describe('parámetros del listado de Recepción', () => {
  it('conserva la búsqueda, los filtros y la paginación del listado normal', () => {
    expect(buildOrderListParams({ ...filters, ...dates, importedOnly: false })).toEqual({
      q: 'Lote 7',
      estado: 'completo',
      clientes: 'Cliente A,Cliente B',
      fecha_desde: '2026-11-01',
      fecha_hasta: '2026-12-01',
      page: 2,
      limit: 50,
    })
  })

  it('envía imported=1 y mantiene q al levantar el rango de fechas', () => {
    const { range } = rangeForImported(true, dates, null)
    expect(buildOrderListParams({ ...filters, ...range, page: 1, importedOnly: true })).toEqual({
      q: 'Lote 7',
      estado: 'completo',
      clientes: 'Cliente A,Cliente B',
      fecha_desde: undefined,
      fecha_hasta: undefined,
      page: 1,
      limit: 50,
      imported: 1,
    })
  })
})

describe('rango de fechas al alternar Importados', () => {
  it('guarda el rango original y lo restaura aunque se editen las fechas en Importados', () => {
    const { range, previous } = rangeForImported(true, dates, null)
    expect(range).toEqual({ fechaDesde: '', fechaHasta: '' })
    expect(previous).toEqual(dates)
    const edited = { ...range, fechaDesde: '2026-01-01' }
    expect(rangeForImported(false, edited, previous)).toEqual({ range: dates, previous: null })
  })

  it('conserva el rango vigente si no hay un rango guardado', () => {
    expect(rangeForImported(false, dates, null)).toEqual({ range: dates, previous: null })
  })
})
