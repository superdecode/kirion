import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import jwt from 'jsonwebtoken'

vi.mock('../config/env.js', () => ({ default: { JWT_SECRET: 'test-secret' } }))
vi.mock('../config/database.js', () => ({
  isDatabaseUnavailableError: vi.fn((error) => error?.code === 'ECHECKOUTTIMEOUT'),
  query: vi.fn(),
  tenantQuery: vi.fn(),
}))

const { query, tenantQuery } = await import('../config/database.js')
const { authenticateToken, loadFullUser } = await import('../shared/middleware/auth.js')
const { tokenCheckCache, fullUserCache, tokenLastGood, userLastGood } = await import('../shared/middleware/authCache.js')
const { moduleGuard, clearModuleAccessCache } = await import('../modules/middleware/moduleGuard.js')

const MIN = 60 * 1000
const dbDown = () => Object.assign(new Error('pool exhausted'), { code: 'ECHECKOUTTIMEOUT' })

function makeToken(jti = 'jti-1') {
  return jwt.sign({ id: 7, jti, tenant_id: 't1', rol_id: 3 }, 'test-secret', { expiresIn: '1h' })
}
function makeReq(token) {
  return { headers: { authorization: `Bearer ${token}` } }
}
function makeRes() {
  return {
    _status: null,
    _body: null,
    status(c) { this._status = c; return this },
    json(b) { this._body = b; return this },
  }
}
const okRow = { rows: [{ blacklisted: false, password_changed_at: null, permisos_changed_at: null }] }

describe('auth cache lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    tokenCheckCache.clear()
  })
  afterEach(() => vi.useRealTimers())

  it('keeps a validated token for 3 minutes, not 10 seconds', () => {
    tokenCheckCache.set('j', true)
    vi.advanceTimersByTime(170 * 1000)
    expect(tokenCheckCache.get('j')).toBe(true)
    vi.advanceTimersByTime(20 * 1000)
    expect(tokenCheckCache.get('j')).toBeUndefined()
  })
})

describe('authenticateToken when the database is unavailable', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    query.mockReset()
    tokenCheckCache.clear()
    tokenLastGood.clear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => vi.useRealTimers())

  it('lets a recently validated token through instead of answering 503', async () => {
    query.mockResolvedValueOnce(okRow)
    const token = makeToken()
    await authenticateToken(makeReq(token), makeRes(), vi.fn())

    vi.advanceTimersByTime(4 * MIN) // fresh cache expired, stale window still open
    query.mockRejectedValueOnce(dbDown())
    const res = makeRes()
    const next = vi.fn()
    await authenticateToken(makeReq(token), res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(res._status).toBeNull()
  })

  it('still answers 503 for a token never validated on this instance', async () => {
    query.mockRejectedValueOnce(dbDown())
    const res = makeRes()
    const next = vi.fn()
    await authenticateToken(makeReq(makeToken('never-seen')), res, next)

    expect(res._status).toBe(503)
    expect(next).not.toHaveBeenCalled()
  })

  it('stops trusting a token once the stale window has passed', async () => {
    query.mockResolvedValueOnce(okRow)
    const token = makeToken()
    await authenticateToken(makeReq(token), makeRes(), vi.fn())

    vi.advanceTimersByTime(16 * MIN)
    query.mockRejectedValueOnce(dbDown())
    const res = makeRes()
    await authenticateToken(makeReq(token), res, vi.fn())

    expect(res._status).toBe(503)
  })

  it('never lets a revoked token through, even if it was valid before', async () => {
    const token = makeToken('revoked-1')
    query.mockResolvedValueOnce(okRow)
    await authenticateToken(makeReq(token), makeRes(), vi.fn())

    vi.advanceTimersByTime(4 * MIN)
    query.mockResolvedValueOnce({ rows: [{ blacklisted: true }] })
    const revokedRes = makeRes()
    await authenticateToken(makeReq(token), revokedRes, vi.fn())
    expect(revokedRes._status).toBe(401)

    vi.advanceTimersByTime(4 * MIN)
    query.mockRejectedValueOnce(dbDown())
    const res = makeRes()
    const next = vi.fn()
    await authenticateToken(makeReq(token), res, next)

    expect(res._status).toBe(503)
    expect(next).not.toHaveBeenCalled()
  })
})

describe('loadFullUser when the database is unavailable', () => {
  const userRow = {
    id: 7, codigo: 'U7', nombre_completo: 'Op', email: 'a@b.c', rol_id: 3,
    es_admin_tenant: false, estado: 'ACTIVO', tenant_id: 't1', zona_horaria: 'America/Mexico_City',
    permisos_override: null, rol_nombre: 'Operador', rol_permisos: {}, tenant_zona_horaria: null,
  }
  const makeUserReq = () => ({ tenantId: 't1', user: { id: 7, tenant_id: 't1' } })

  beforeEach(() => {
    vi.useFakeTimers()
    tenantQuery.mockReset()
    fullUserCache.clear()
    userLastGood.clear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => vi.useRealTimers())

  it('reuses the last loaded user instead of answering 503', async () => {
    tenantQuery.mockResolvedValueOnce({ rows: [userRow] })
    await loadFullUser(makeUserReq(), makeRes(), vi.fn())

    vi.advanceTimersByTime(4 * MIN)
    tenantQuery.mockRejectedValueOnce(dbDown())
    const req = makeUserReq()
    const res = makeRes()
    const next = vi.fn()
    await loadFullUser(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(req.fullUser.id).toBe(7)
    expect(res._status).toBeNull()
  })

  it('answers 503 when no earlier copy of the user exists', async () => {
    tenantQuery.mockRejectedValueOnce(dbDown())
    const res = makeRes()
    const next = vi.fn()
    await loadFullUser(makeUserReq(), res, next)

    expect(res._status).toBe(503)
    expect(next).not.toHaveBeenCalled()
  })
})

describe('moduleGuard when the database is unavailable', () => {
  const makeReq = () => ({ tenantId: 't1', tenantReadOnly: false, method: 'GET' })

  beforeEach(() => {
    vi.useFakeTimers()
    query.mockReset()
    clearModuleAccessCache()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => vi.useRealTimers())

  it('keeps serving a module the tenant had access to a moment ago', async () => {
    query.mockResolvedValueOnce({ rows: [{ enabled: true }] })
    await moduleGuard('surtido')(makeReq(), makeRes(), vi.fn())

    vi.advanceTimersByTime(2 * MIN) // 30 s cache expired, stale window open
    query.mockRejectedValueOnce(dbDown())
    const res = makeRes()
    const next = vi.fn()
    await moduleGuard('surtido')(makeReq(), res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(res._status).toBeNull()
  })

  it('never serves from the stale copy when access was denied', async () => {
    query.mockResolvedValueOnce({ rows: [{ enabled: false }] })
    await moduleGuard('surtido')(makeReq(), makeRes(), vi.fn())

    vi.advanceTimersByTime(2 * MIN)
    query.mockRejectedValueOnce(dbDown())
    const res = makeRes()
    const next = vi.fn()
    await moduleGuard('surtido')(makeReq(), res, next)

    expect(next).not.toHaveBeenCalled()
    expect([403, 503]).toContain(res._status)
  })
})
