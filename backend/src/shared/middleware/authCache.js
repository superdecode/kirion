// Short-lived per-instance cache for the two auth lookups that run on every
// request (token revocation check, user/permissions load). Scanners hit the API
// several times a second, so these two lookups dominated per-scan latency.
//
// Revocation latency: a deactivated user, changed permissions or password reset
// is honoured after at most AUTH_CACHE_TTL_MS (3 minutes by default, agreed with
// the product owner) on instances that cached the entry. Logout on the same
// instance drops the entry immediately.
//
// Stale-if-error: a second, longer-lived copy (AUTH_STALE_TTL_MS, 15 minutes) of
// each successful lookup is only consulted when the database cannot answer, so a
// database blip does not turn a valid session into 503s. It is dropped whenever a
// fresh lookup says the token is revoked.

const DEFAULT_TTL_MS = 180_000
const DEFAULT_STALE_TTL_MS = 15 * 60_000
const MAX_ENTRIES = 2000

export function createTtlCache({ ttlMs = DEFAULT_TTL_MS, maxEntries = MAX_ENTRIES, now = () => Date.now() } = {}) {
  const store = new Map()

  return {
    get(key) {
      const entry = store.get(key)
      if (!entry) return undefined
      if (now() - entry.at > ttlMs) {
        store.delete(key)
        return undefined
      }
      return entry.value
    },
    set(key, value) {
      if (store.size >= maxEntries) {
        const cutoff = now() - ttlMs
        for (const [k, v] of store) if (v.at < cutoff) store.delete(k)
        if (store.size >= maxEntries) store.delete(store.keys().next().value)
      }
      store.set(key, { value, at: now() })
    },
    delete(key) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
  }
}

const envTtl = parseInt(process.env.AUTH_CACHE_TTL_MS, 10)
const ttlMs = Number.isFinite(envTtl) && envTtl >= 0 ? envTtl : DEFAULT_TTL_MS

export const tokenCheckCache = createTtlCache({ ttlMs })
export const fullUserCache = createTtlCache({ ttlMs })

const envStaleTtl = parseInt(process.env.AUTH_STALE_TTL_MS, 10)
const staleTtlMs = Number.isFinite(envStaleTtl) && envStaleTtl >= 0 ? envStaleTtl : DEFAULT_STALE_TTL_MS

export const tokenLastGood = createTtlCache({ ttlMs: staleTtlMs })
export const userLastGood = createTtlCache({ ttlMs: staleTtlMs })

export function forgetAuthEntries({ jti, userId, tenantId }) {
  if (jti) {
    tokenCheckCache.delete(jti)
    tokenLastGood.delete(jti)
  }
  if (userId && tenantId) {
    fullUserCache.delete(`${tenantId}:${userId}`)
    userLastGood.delete(`${tenantId}:${userId}`)
  }
}
