import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../stores/authStore', () => ({ useAuthStore: { getState: () => ({ token: 'tkn' }) } }))

const { captureApiError } = await import('./errorTelemetry')

const apiError = (status, url = '/api/x') => ({ response: { status, data: {} }, config: { url, method: 'get' }, message: 'fail' })

describe('captureApiError', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn(() => Promise.resolve({}))
    vi.stubGlobal('window', { location: { origin: 'https://app.test', href: 'https://app.test/p', pathname: '/p' } })
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('does not report capacity errors, which would add load to an overloaded server', () => {
    for (const status of [502, 503, 504]) captureApiError(apiError(status, `/api/cap-${status}`))
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('still reports other server errors', () => {
    captureApiError(apiError(500, '/api/boom'))
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('ignores client errors', () => {
    captureApiError(apiError(404, '/api/missing'))
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})
