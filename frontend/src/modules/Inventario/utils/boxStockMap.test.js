import { describe, expect, it } from 'vitest'
import { buildBoxStockMap, isStockIndexReady } from './boxStockMap'

describe('isStockIndexReady', () => {
  it('is false for the values a reload leaves in the store', () => {
    expect(isStockIndexReady(null)).toBe(false)
    expect(isStockIndexReady({})).toBe(false)
    expect(isStockIndexReady(new Map())).toBe(false)
  })

  it('is true once the stock produced entries', () => {
    const map = buildBoxStockMap([{ customizeBarcode: 'ABC123', customizeCode: 'SKU1', availableAmount: 2 }])
    expect(isStockIndexReady(map)).toBe(true)
  })

  it('survives a JSON round trip only as an empty object, which is not ready', () => {
    const map = buildBoxStockMap([{ customizeBarcode: 'ABC123', availableAmount: 1 }])
    expect(isStockIndexReady(JSON.parse(JSON.stringify(map)))).toBe(false)
  })
})
