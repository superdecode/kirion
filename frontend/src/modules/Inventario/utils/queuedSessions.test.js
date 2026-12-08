import { describe, expect, it } from 'vitest'
import { queuedInventorySessions } from './queuedSessions'

describe('queuedInventorySessions', () => {
  it('counts queued sessions and their scans, ignoring other items', () => {
    const queue = [
      { type: 'inventario_session', payload: { scans: [{}, {}, {}] } },
      { type: 'inventario_session', payload: { scans: [{}] } },
      { type: 'recepcion_scan', payload: { scans: [{}] } },
      { type: 'inventario_session', payload: {} },
    ]
    expect(queuedInventorySessions(queue)).toEqual({ sessions: 3, scans: 4 })
  })

  it('returns zeros for an empty or missing queue', () => {
    expect(queuedInventorySessions([])).toEqual({ sessions: 0, scans: 0 })
    expect(queuedInventorySessions(undefined)).toEqual({ sessions: 0, scans: 0 })
  })
})
