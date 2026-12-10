import { describe, it, expect, vi } from 'vitest'
import {
  GRACE_SECONDS,
  ACTIVE_WINDOW_SECONDS,
  sessionMode,
  isExemptFromSingleSession,
  registerLogin,
  getSessionStatus,
  endSession,
} from '../core/services/sessionRegistry.js'

// Scripted database: each call returns the next queued answer ({ rows }) or an empty one.
function fakeRun(...answers) {
  const queue = [...answers]
  const run = vi.fn(async () => queue.shift() ?? { rows: [] })
  return run
}
const sqlOf = (run, i) => run.mock.calls[i][0]
const paramsOf = (run, i) => run.mock.calls[i][1]

const base = { jti: 'new-jti', tenantId: 't1', userId: 7, deviceId: 'dev-new-1234', ip: '1.1.1.1', userAgent: 'UA' }

describe('sessionMode', () => {
  it('defaults to warn: reminders only, so shipping the code never signs anybody out', () => {
    expect(sessionMode({})).toBe('warn')
    expect(sessionMode({ SINGLE_SESSION_MODE: 'garbage' })).toBe('warn')
  })
  it('accepts off, observe, warn and enforce in any case', () => {
    expect(sessionMode({ SINGLE_SESSION_MODE: 'Observe' })).toBe('observe')
    expect(sessionMode({ SINGLE_SESSION_MODE: 'OFF' })).toBe('off')
    expect(sessionMode({ SINGLE_SESSION_MODE: 'Enforce' })).toBe('enforce')
  })
})

describe('isExemptFromSingleSession', () => {
  it('exempts tenant admins by default and lets the switch turn that off', () => {
    expect(isExemptFromSingleSession({ es_admin_tenant: true }, {})).toBe(true)
    expect(isExemptFromSingleSession({ es_admin_tenant: true }, { SINGLE_SESSION_EXEMPT_ADMINS: 'false' })).toBe(false)
    expect(isExemptFromSingleSession({ es_admin_tenant: false }, {})).toBe(false)
  })
})

describe('registerLogin', () => {
  it('does nothing when the mode is off', async () => {
    const run = fakeRun()
    const out = await registerLogin(run, { ...base, mode: 'off', exempt: false })
    expect(run).not.toHaveBeenCalled()
    expect(out).toEqual({ others: 0, evicting: 0 })
  })

  it('observe: records the session and counts other active devices without touching them', async () => {
    const run = fakeRun({ rows: [] }, { rows: [] }, { rows: [{ jti: 'old' }] })
    const out = await registerLogin(run, { ...base, mode: 'observe', exempt: false })

    expect(out).toEqual({ others: 1, evicting: 0 })
    const allSql = run.mock.calls.map(([sql]) => sql).join('\n')
    expect(allSql).toMatch(/INSERT INTO user_sessions/)
    expect(allSql).not.toMatch(/SET evict_at/)
  })

  it('enforce: starts the grace period of every other active device', async () => {
    const run = fakeRun({ rows: [] }, { rows: [] }, { rows: [{ jti: 'old-1' }, { jti: 'old-2' }] })
    const out = await registerLogin(run, { ...base, mode: 'enforce', exempt: false })

    expect(out).toEqual({ others: 2, evicting: 2 })
    const i = run.mock.calls.findIndex(([sql]) => /SET evict_at/.test(sql))
    expect(i).toBeGreaterThan(-1)
    expect(paramsOf(run, i)).toContain(GRACE_SECONDS)
    expect(sqlOf(run, i)).toMatch(/COALESCE\(evict_at/)
    expect(sqlOf(run, i)).toMatch(/jti <> \$3/)
    expect(sqlOf(run, i)).toMatch(/device_id IS DISTINCT FROM \$4/)
    expect(paramsOf(run, i)).toContain(ACTIVE_WINDOW_SECONDS)
  })

  it('enforce but exempt: behaves like observe', async () => {
    const run = fakeRun({ rows: [] }, { rows: [] }, { rows: [{ jti: 'old' }] })
    const out = await registerLogin(run, { ...base, mode: 'enforce', exempt: true })
    expect(out).toEqual({ others: 1, evicting: 0 })
    expect(run.mock.calls.map(([sql]) => sql).join('\n')).not.toMatch(/SET evict_at/)
  })

  it('a new login from the same device just retires that device older sessions', async () => {
    const run = fakeRun()
    await registerLogin(run, { ...base, mode: 'enforce', exempt: false })
    const retire = run.mock.calls.find(([sql]) => /SET ended_at/.test(sql))
    expect(retire).toBeTruthy()
    expect(retire[0]).toMatch(/device_id = \$4/)
  })

  it('without a device id (old app version) it never retires or evicts by device', async () => {
    const run = fakeRun({ rows: [] }, { rows: [{ jti: 'old' }] })
    await registerLogin(run, { ...base, deviceId: null, mode: 'enforce', exempt: false })
    expect(run.mock.calls.some(([sql]) => /SET ended_at/.test(sql))).toBe(false)
  })

  it('only sessions seen recently count as active, so a forgotten tab is not an accomplice', async () => {
    const run = fakeRun()
    await registerLogin(run, { ...base, mode: 'observe', exempt: false })
    const count = run.mock.calls.find(([sql]) => /last_seen_at >/.test(sql))
    expect(count).toBeTruthy()
    expect(count[1]).toContain(ACTIVE_WINDOW_SECONDS)
  })
})

describe('getSessionStatus', () => {
  const row = (over) => ({ rows: [{ evicting: false, expired: false, seconds_left: null, shared: false, ...over }] })

  it('reports ok (and records the heartbeat) for a normal session', async () => {
    const run = fakeRun(row())
    expect(await getSessionStatus(run, 'j1')).toEqual({ state: 'ok', secondsLeft: null, shared: false })
    expect(sqlOf(run, 0)).toMatch(/SET last_seen_at = now\(\)/)
    expect(paramsOf(run, 0)).toEqual(['j1', ACTIVE_WINDOW_SECONDS])
  })

  it('flags a shared account when another device is active', async () => {
    const run = fakeRun(row({ shared: true }))
    expect(await getSessionStatus(run, 'j1')).toEqual({ state: 'ok', secondsLeft: null, shared: true })
    expect(sqlOf(run, 0)).toMatch(/o\.device_id IS DISTINCT FROM user_sessions\.device_id/)
    expect(sqlOf(run, 0)).toMatch(/o\.last_seen_at > now\(\)/)
  })

  it('never flags exempt users (admins)', async () => {
    const run = fakeRun(row({ shared: true }))
    expect((await getSessionStatus(run, 'j1', { exempt: true })).shared).toBe(false)
  })

  it('reports the seconds left while the grace period runs', async () => {
    const run = fakeRun(row({ evicting: true, seconds_left: 41, shared: true }))
    expect(await getSessionStatus(run, 'j1')).toEqual({ state: 'evicting', secondsLeft: 41, shared: true })
  })

  it('reports expired once the grace period is over', async () => {
    const run = fakeRun(row({ evicting: true, expired: true, seconds_left: 0 }))
    expect(await getSessionStatus(run, 'j1')).toEqual({ state: 'expired', secondsLeft: 0, shared: false })
  })

  it('treats a token with no session row (issued before this feature) as ok and not shared', async () => {
    expect(await getSessionStatus(fakeRun({ rows: [] }), 'legacy')).toEqual({ state: 'ok', secondsLeft: null, shared: false })
  })
})

describe('endSession', () => {
  it('marks the session ended', async () => {
    const run = fakeRun()
    await endSession(run, 'j1')
    expect(sqlOf(run, 0)).toMatch(/SET ended_at = now\(\)/)
    expect(paramsOf(run, 0)).toEqual(['j1'])
  })
})
