import { describe, expect, it } from 'vitest'
import { mergeSnapshots, queuedLoteSnapshots } from './queuedLote'

const commit = (orders) => ({ type: 'lote_commit', payload: { orders } })
const ev = (result, at = '2026-12-08T10:00:00.000Z') => ({ scan_result: result, scanned_at: at })

describe('queuedLoteSnapshots', () => {
  it('counts ok events per order and locks complete orders', () => {
    const map = queuedLoteSnapshots([commit([
      { outbound_order_no: 'A', total_expected: 2, events: [ev('ok'), ev('ok'), ev('duplicate')] },
      { outbound_order_no: 'B', total_expected: 3, events: [ev('ok')] },
    ])])
    expect(map.get('A')).toMatchObject({ total_scanned: 2, total_expected: 2, locked: true, pendingSync: true })
    expect(map.get('B')).toMatchObject({ total_scanned: 1, total_expected: 3, locked: false })
  })

  it('adds up several queued commits for the same order', () => {
    const map = queuedLoteSnapshots([
      commit([{ outbound_order_no: 'A', total_expected: 2, events: [ev('ok')] }]),
      commit([{ outbound_order_no: 'A', total_expected: 2, events: [ev('ok', '2026-12-08T11:00:00.000Z')] }]),
    ])
    expect(map.get('A')).toMatchObject({ total_scanned: 2, locked: true, completed_at: '2026-12-08T11:00:00.000Z' })
  })

  it('ignores other queue item types and empty queues', () => {
    expect(queuedLoteSnapshots([{ type: 'recepcion_scan', payload: {} }]).size).toBe(0)
    expect(queuedLoteSnapshots(undefined).size).toBe(0)
  })
})

describe('mergeSnapshots', () => {
  it('keeps the server row when both exist', () => {
    const server = new Map([['A', { total_scanned: 9 }]])
    const queued = new Map([['A', { total_scanned: 1 }], ['B', { total_scanned: 2 }]])
    const merged = mergeSnapshots(server, queued)
    expect(merged.get('A').total_scanned).toBe(9)
    expect(merged.get('B').total_scanned).toBe(2)
  })
})
