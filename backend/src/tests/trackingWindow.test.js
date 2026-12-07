import { describe, it, expect } from 'vitest'
import { parseTrackingWindow, buildTrackingWindowClause } from '../modules/wms/utils/trackingWindow.js'

describe('parseTrackingWindow', () => {
  it('returns no window when days is missing or invalid (full list, as before)', () => {
    for (const q of [{}, { days: '' }, { days: 'abc' }, { days: '0' }, { days: '-5' }]) {
      expect(parseTrackingWindow(q).days).toBeNull()
    }
  })
  it('parses days and clamps it', () => {
    expect(parseTrackingWindow({ days: '30' }).days).toBe(30)
    expect(parseTrackingWindow({ days: '999999' }).days).toBe(3650)
  })
  it('trims and caps include', () => {
    expect(parseTrackingWindow({ days: '7', include: '  OBC-1 ' }).include).toBe('OBC-1')
    expect(parseTrackingWindow({ days: '7', include: 'x'.repeat(500) }).include).toHaveLength(100)
    expect(parseTrackingWindow({ days: '7' }).include).toBeNull()
  })
})

describe('buildTrackingWindowClause', () => {
  it('adds nothing without a window', () => {
    expect(buildTrackingWindowClause({ days: null, include: 'OBC-1' })).toEqual({ sql: '', params: [] })
  })
  it('filters by last activity with numbered parameters', () => {
    const { sql, params } = buildTrackingWindowClause({ days: 30, include: null }, 2)
    expect(params).toEqual([30])
    expect(sql).toContain('make_interval(days => $2::int)')
    expect(sql).toContain('COALESCE(ot.updated_at, stats.last_session_at, stats.first_session_at)')
    expect(sql).not.toContain('$3')
  })
  it('always keeps the requested order, however old', () => {
    const { sql, params } = buildTrackingWindowClause({ days: 30, include: 'OBC-1' }, 2)
    expect(params).toEqual([30, 'OBC-1'])
    expect(sql).toContain('= $3')
  })
})
