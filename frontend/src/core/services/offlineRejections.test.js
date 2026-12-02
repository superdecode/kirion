import { describe, it, expect } from 'vitest'
import {
  MAX_DEAD_LETTERS,
  queueItemToLetter,
  appendDeadLetter,
  discardSummary,
} from './offlineRejections'

describe('queueItemToLetter', () => {
  it('keeps the module payload and the reason', () => {
    const item = { id: 7, type: 'despacho_folio_scan', payload: { folioId: 'offline-f-1', body: { codigo_caja: 'A' } } }
    const letter = queueItemToLetter(item, 'rechazado', 1000)
    expect(letter).toMatchObject({ id: 7, type: 'despacho_folio_scan', payload: item.payload, reason: 'rechazado', at: 1000 })
  })

  it('maps dropscan scans and session creates', () => {
    const scan = queueItemToLetter({ id: 1, kind: 'scan', sessionId: 's', codigo_guia: 'G' }, 'x', 5)
    expect(scan.type).toBe('dropscan_scan')
    expect(scan.payload.codigo_guia).toBe('G')
    const create = queueItemToLetter({ id: 2, kind: 'create_session', tempSessionId: 'offline-1' }, 'x', 5)
    expect(create.type).toBe('dropscan_create_session')
  })
})

describe('appendDeadLetter', () => {
  it('appends immutably', () => {
    const list = Object.freeze([{ id: 1 }])
    const next = appendDeadLetter(list, { id: 2 })
    expect(next).toEqual([{ id: 1 }, { id: 2 }])
    expect(list).toHaveLength(1)
  })

  it('caps at the newest 500', () => {
    const list = Array.from({ length: MAX_DEAD_LETTERS }, (_, i) => ({ id: i }))
    const next = appendDeadLetter(list, { id: 'new' })
    expect(next).toHaveLength(MAX_DEAD_LETTERS)
    expect(next[0]).toEqual({ id: 1 })
    expect(next.at(-1)).toEqual({ id: 'new' })
  })
})

describe('discardSummary', () => {
  it('names the discarded count', () => {
    expect(discardSummary(3)).toBe('3 elementos descartados, revisa pendientes rechazados')
    expect(discardSummary(1)).toBe('1 elementos descartados, revisa pendientes rechazados')
  })
})

import { pruneRejections, REJECTION_MAX_AGE_MS, REJECTION_MAX_ENTRIES } from './offlineRejections'

describe('pruneRejections (L8)', () => {
  const DAY = 24 * 60 * 60 * 1000
  const now = 100 * DAY

  it('drops entries older than 14 days from the maps and the time index', () => {
    const out = pruneRejections(
      { rejectedFolios: { a: 'x', b: 'y' }, rejectedFolioNumeros: { a: 'F-1' }, rejectedSessions: { s1: 'z' }, rejectionTimes: { a: now - 15 * DAY, b: now - DAY, s1: now - 20 * DAY } },
      now,
    )
    expect(out.rejectedFolios).toEqual({ b: 'y' })
    expect(out.rejectedFolioNumeros).toEqual({})
    expect(out.rejectedSessions).toEqual({})
    expect(out.rejectionTimes).toEqual({ b: now - DAY })
    expect(REJECTION_MAX_AGE_MS).toBe(14 * DAY)
  })

  it('stamps entries that have no time yet instead of deleting them', () => {
    const out = pruneRejections({ rejectedFolios: { a: 'x' }, rejectedFolioNumeros: {}, rejectedSessions: {}, rejectionTimes: {} }, now)
    expect(out.rejectedFolios).toEqual({ a: 'x' })
    expect(out.rejectionTimes.a).toBe(now)
  })

  it('keeps only the newest 200 entries per map', () => {
    const folios = {}
    const times = {}
    for (let i = 0; i < 205; i++) { folios[`f${i}`] = 'r'; times[`f${i}`] = now - 1000 + i }
    const out = pruneRejections({ rejectedFolios: folios, rejectedFolioNumeros: {}, rejectedSessions: {}, rejectionTimes: times }, now)
    expect(Object.keys(out.rejectedFolios)).toHaveLength(REJECTION_MAX_ENTRIES)
    expect(out.rejectedFolios.f0).toBeUndefined()
    expect(out.rejectedFolios.f204).toBe('r')
  })

  it('does not mutate its input', () => {
    const input = Object.freeze({ rejectedFolios: Object.freeze({ a: 'x' }), rejectedFolioNumeros: {}, rejectedSessions: {}, rejectionTimes: Object.freeze({ a: 1 }) })
    expect(() => pruneRejections(input, now)).not.toThrow()
  })
})
