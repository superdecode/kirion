import { describe, it, expect } from 'vitest'
import { labelPlan, autoNeedsLabeling } from './labelPlan'

const boxes = { logisticsTrackNo: 'NEW1', thirdOrderNo: 'OLD1', outboundBoxCount: 6 }
const sku = { logisticsTrackNo: 'X1', thirdOrderNo: 'X1', outboundBoxCount: 2, remark: '换新产品标SXMX39061' }
const none = { logisticsTrackNo: 'X1', thirdOrderNo: 'X1', outboundBoxCount: 2 }

describe('labelPlan', () => {
  it('detects outer boxes and internal SKU independently', () => {
    expect(labelPlan(boxes).cajas).toEqual({ on: true, cantidad: 6 })
    expect(labelPlan(boxes).sku.on).toBe(false)
    expect(labelPlan(sku).cajas.on).toBe(false)
    expect(labelPlan(sku).sku).toEqual({ on: true, codigo: 'SXMX39061', cantidad: null })
    expect(autoNeedsLabeling(sku)).toBe(true)
    expect(autoNeedsLabeling(none)).toBe(false)
  })
  it('lets what was captured by hand win over the sheet', () => {
    const plan = labelPlan(boxes, { etiqueta_cajas: false, etiqueta_sku: true, sku_codigo: 'ABC1', sku_etiquetas: 40 })
    expect(plan.manual).toBe(true)
    expect(plan.cajas.on).toBe(false)
    expect(plan.sku).toEqual({ on: true, codigo: 'ABC1', cantidad: 40 })
  })
})
