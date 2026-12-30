import { describe, it, expect, vi } from 'vitest'
import { buildOrderIndex } from './etiquetado'
import { processCompletion, submitCompletion, countOutcomes, suggestedSkuDiscount } from './completeFlow'

const needs = { logisticsTrackNo: 'NEW', thirdOrderNo: 'OLD' }
const index = buildOrderIndex(['OBC-1', 'OBC-2', 'OBC-3', 'OBC-4'].map((n) => ({ outboundOrderNo: n, ...needs })))
const t = (k) => k
const describe_ = (r) => r.code

// Servidor simulado: OBC-1 asignada, OBC-2 ya completada, OBC-3 sin operador, OBC-4 cancelada.
const serverReply = {
  'OBC-1': { ok: true, code: 'completed', operador: 'ANA' },
  'OBC-2': { ok: false, code: 'already_completed', operador: 'LUIS' },
  'OBC-3': { ok: false, code: 'no_assignee' },
  'OBC-4': { ok: false, code: 'cancelled' },
}
const complete = vi.fn(async (orders) => ({ data: { results: orders.map((o) => ({ obc: o.obc, ...serverReply[o.obc] })) } }))
const run = (codes, extra = {}) => processCompletion({ codes, index, vaMap: {}, assignment: null, complete, describe: describe_, t, ...extra })

describe('processCompletion dispatched warning', () => {
  it('keeps a dispatched order completed (ok) and adds an informational warning', async () => {
    const reply = vi.fn(async (orders) => ({ data: { results: orders.map((o) => ({ obc: o.obc, ok: true, code: 'completed', operador: 'ANA', warning: 'dispatched' })) } }))
    const { entries } = await run(['OBC-1'], { complete: reply })
    expect(entries[0]).toMatchObject({ ok: true, warning: true })
    expect(entries[0].text).toContain('va.warn.dispatched')
    expect(countOutcomes(entries)).toEqual({ ok: 1, bad: 0 })
  })
})

describe('processCompletion', () => {
  it('a mixed list completes the valid ones and explains each of the others', async () => {
    const { entries, needAssign } = await run(['obc-1', 'OBC-2', 'OBC-3', 'OBC-4', 'NOPE-9'])
    const byObc = Object.fromEntries(entries.map((e) => [e.obc, e]))
    expect(byObc['OBC-1']).toMatchObject({ ok: true, operador: 'ANA' })
    expect(byObc['OBC-2'].code).toBe('already_completed')
    expect(byObc['OBC-3'].code).toBe('no_assignee')
    expect(byObc['OBC-4'].code).toBe('cancelled')
    expect(byObc['NOPE-9']).toMatchObject({ ok: false, code: 'not_found_sheet' })
    expect(countOutcomes(entries)).toEqual({ ok: 1, bad: 4 })
    expect(needAssign.map((o) => o.obc)).toEqual(['OBC-3'])
  })

  it('does not send nonexistent codes to the server and keeps going when the server fails', async () => {
    complete.mockClear()
    const none = await run(['NOPE-1'])
    expect(complete).not.toHaveBeenCalled()
    expect(none.entries[0].code).toBe('not_found_sheet')
    const failing = await run(['OBC-1', 'NOPE-2'], { complete: async () => { throw new Error('red') } })
    expect(failing.entries.map((e) => e.code).sort()).toEqual(['error', 'not_found_sheet'])
  })

  it('sends the requiere flag and boxes, and passes the assignment to assign and complete', async () => {
    complete.mockClear()
    await run(['OBC-3'], { assignment: { operator_ids: [1, 2] } })
    const [orders, assignment] = complete.mock.calls[0]
    expect(orders[0]).toMatchObject({ obc: 'OBC-3', requiere_etiquetado: true, piezas: null })
    expect(assignment).toEqual({ operator_ids: [1, 2] })
  })
})

describe('decisions while completing', () => {
  const question = { ok: false, code: 'needs_decision', cancelled: false, cajas_faltantes: ['BX1'], cajas: 10, sku_etiquetas: null }
  it('returns what must be asked with the order and the chosen operator', async () => {
    const reply = async (orders) => ({ data: { results: orders.map((o) => ({ obc: o.obc, ...question })) } })
    const { needDecision } = await run(['OBC-1'], { complete: reply, assignment: { operator_ids: [1] } })
    expect(needDecision).toHaveLength(1)
    expect(needDecision[0]).toMatchObject({ order: { obc: 'OBC-1' }, assignment: { operator_ids: [1] }, question: { cajas_faltantes: ['BX1'] } })
  })
  it('keeps the decision when the order still needs an operator', async () => {
    const order = { obc: 'OBC-3', decision: { procesada: true } }
    const { needAssign } = await submitCompletion({ orders: [order], assignment: null, complete, describe: describe_, t })
    expect(needAssign).toEqual([order])
  })
  it('suggests SKU labels in proportion to the missing boxes', () => {
    expect(suggestedSkuDiscount({ cajas: 10, sku_etiquetas: 100 }, 3)).toBe(30)
    expect(suggestedSkuDiscount({ cajas: null, sku_etiquetas: 100 }, 3)).toBe(0)
    expect(suggestedSkuDiscount({ cajas: 10, sku_etiquetas: null }, 3)).toBe(0)
  })
})
