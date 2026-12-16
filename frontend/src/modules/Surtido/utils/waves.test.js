import { describe, it, expect } from 'vitest'
import { buildWaves, buildPickList, locationKey, sanitizeWaveConfig, findUnlocated, NO_LOCATION } from './waves'
import { buildWaveReportHtml, buildReviewReportHtml } from './waveReport'

const order = (obc, n, receiverName = 'MXRC03') => ({
  outboundOrderNo: obc, receiverName,
  packageList: Array.from({ length: n }, (_, i) => ({ customizeCode: `${obc}-${i + 1}`, quantity: 1 })),
})

describe('buildWaves', () => {
  it('keeps destinations apart and respects the box and order limits', () => {
    const { waves } = buildWaves(
      [order('A', 2), order('B', 2), order('C', 1), order('D', 1, 'MXCD06')],
      { maxBoxesPerOrder: 2, maxBoxesPerWave: 4, maxOrdersPerWave: 30 },
    )
    expect(waves.map((w) => [w.destination, w.orders.map((o) => o.obc), w.boxCount])).toEqual([
      ['MXCD06', ['D'], 1],
      ['MXRC03', ['A', 'B'], 4],
      ['MXRC03', ['C'], 1],
    ])
    expect(buildWaves([order('A', 1), order('B', 1)], { maxOrdersPerWave: 1 }).waves).toHaveLength(2)
  })

  it('leaves out big orders and orders already taken', () => {
    const { waves, skipped } = buildWaves([order('A', 3), order('B', 1)], {}, new Set(['B']))
    expect(waves).toEqual([])
    expect(skipped).toEqual({ blocked: 1, size: 1 })
  })

  it('never lets a wave be smaller than the largest accepted order', () => {
    expect(sanitizeWaveConfig({ maxBoxesPerOrder: 5, maxBoxesPerWave: 2 }).maxBoxesPerWave).toBe(5)
  })
})

describe('buildPickList', () => {
  const wave = buildWaves([order('A', 2), order('B', 1)], {}).waves[0]
  const locations = new Map([[locationKey('A-1'), 'A10-01'], [locationKey('B-1'), 'A2-01']])

  it('sorts by location in natural order, boxes without location last', () => {
    const { summary, rows } = buildPickList(wave, locations)
    expect(summary.map((o) => [o.seq, o.obc, o.boxCount])).toEqual([[1, 'A', 2], [2, 'B', 1]])
    expect(rows.map((r) => r.location)).toEqual(['A2-01', 'A10-01', NO_LOCATION])
  })

  it('prints both languages and escapes sheet text', () => {
    const html = buildWaveReportHtml([{ ...wave, destination: '<x>', waveNumber: 'OLA-1' }], locations, 'now')
    expect(html).toContain('合并拣货')
    expect(html).not.toContain('<x>')
  })
})

describe('findUnlocated', () => {
  it('lists the orders with any box without location', () => {
    const waves = buildWaves([order('A', 2), order('B', 1)], {}).waves
    const locations = new Map([[locationKey('A-1'), 'A1'], [locationKey('B-1'), 'A2']])
    const found = findUnlocated(waves, locations)
    expect(found).toEqual([{ obc: 'A', destination: 'MXRC03', missing: ['A-2'] }])
    expect(buildReviewReportHtml(found, 'now')).toContain('A-2')
  })
})

it('skips an order with a box row that has no code', () => {
  const partial = { outboundOrderNo: 'P', receiverName: 'X', packageList: [{ customizeCode: 'P-1' }, { customizeCode: '' }] }
  expect(buildWaves([partial], {}).waves).toEqual([])
})

it('mixes destinations only when asked and prints the destination per order', () => {
  const orders = [order('A', 1, 'Z'), order('B', 1, 'Y')]
  expect(buildWaves(orders, {}).waves).toHaveLength(2)
  const [wave] = buildWaves(orders, { mixDestinations: true }).waves
  expect(wave.destination).toBe('Y, Z')
  expect(buildWaveReportHtml([wave], new Map(), 'now')).toContain('<th>Destino 目的地</th>')
})
