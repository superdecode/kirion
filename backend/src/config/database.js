import pg from 'pg'
import env from './env.js'

const { Pool, types } = pg

// All `timestamp` (no time zone) columns store UTC wall-clock (DB session TimeZone
// is UTC). pg's default parser for OID 1114 has no offset to read from the wire
// value, so it falls back to `new Date(y, m, d, h, mi, s)` — the multi-arg local
// constructor — which reinterprets those UTC digits in the Node process's own
// timezone. Anywhere that process isn't running under TZ=UTC (e.g. local dev), every
// plain timestamp column (ultimo_acceso, created_at, ...) comes back shifted by the
// host's UTC offset. Force UTC parsing explicitly so the value is correct everywhere.
types.setTypeParser(1114, (val) => (val === null ? null : new Date(`${val.replace(' ', 'T')}Z`)))

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TRANSIENT_DB_ERROR_CODES = new Set([
  '57P01', // admin shutdown
  '57P03', // cannot connect now
  '53300', // too many connections
  '08000', // connection exception
  '08003', // connection does not exist
  '08006', // connection failure
  '08001', // unable to establish connection
  'ECHECKOUTTIMEOUT',
  'DB_QUERY_DEADLINE',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
])
const DEFAULT_POOL_MAX = env.NODE_ENV === 'production' ? 4 : 5
const DB_POOL_MAX = parseInt(process.env.DB_POOL_MAX, 10) || DEFAULT_POOL_MAX
const DB_IDLE_TIMEOUT_MS = parseInt(process.env.DB_IDLE_TIMEOUT_MS, 10) || 5000
const DB_CONNECTION_TIMEOUT_MS = parseInt(process.env.DB_CONNECTION_TIMEOUT_MS, 10) || 5000
const DB_QUERY_TIMEOUT_MS = parseInt(process.env.DB_QUERY_TIMEOUT_MS, 10) || 12000
const DB_STATEMENT_TIMEOUT_MS = parseInt(process.env.DB_STATEMENT_TIMEOUT_MS, 10) || 12000

// Under a traffic burst the pool (max 4 in prod — this runs as a single Vercel
// function) can have every connection checked out when a new request arrives,
// so pool.connect() throws ECHECKOUTTIMEOUT well before the DB itself is in
// trouble. tenantQuery already retried this once; tenantTransaction and the
// manual-client helpers below did not, so a burst turned pool contention into
// flat 500s on every write endpoint instead of the request just waiting out a
// still-brief backlog. This gives every pool.connect() call one retry with a
// short jittered backoff before giving up.
async function connectWithRetry(targetPool) {
  try {
    return await targetPool.connect()
  } catch (err) {
    if (err.code !== 'ECHECKOUTTIMEOUT') throw err
    await new Promise(r => setTimeout(r, 200 + Math.random() * 200))
    return targetPool.connect()
  }
}

function assertTenantId(tenantId) {
  if (!tenantId || !UUID_RE.test(tenantId)) {
    throw new Error(`Invalid tenantId: ${String(tenantId).slice(0, 40)}`)
  }
}

export function isDatabaseUnavailableError(error) {
  if (!error) return false
  if (TRANSIENT_DB_ERROR_CODES.has(error.code)) return true
  const message = String(error.message || '').toLowerCase()
  return (
    message.includes('not accepting connections') ||
    message.includes('terminating connection due to administrator command') ||
    message.includes('connection terminated unexpectedly') ||
    message.includes('connection timeout') ||
    message.includes('authentication did not complete') ||
    message.includes('failed to connect to database') ||
    message.includes('timeout expired') ||
    message.includes('socket hang up')
  )
}

// Roll back and hand the client back. A client whose ROLLBACK fails, or whose
// original error was a connection/timeout one, may be mid-query or half-dead:
// returning it to the pool would let the next request inherit an aborted
// transaction (and a frozen serverless instance would leave it "idle in
// transaction" on the pooler). Destroy it instead (release(true)).
async function rollbackAndRelease(client, originalErr) {
  let destroy = isDatabaseUnavailableError(originalErr)
  try { await client.query('ROLLBACK') } catch { destroy = true }
  client.release(destroy)
}

const pool = new Pool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: env.DB_NAME,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  ssl: env.DB_SSL ? { rejectUnauthorized: false } : false,
  max: DB_POOL_MAX,
  idleTimeoutMillis: DB_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS,
  query_timeout: DB_QUERY_TIMEOUT_MS,
  statement_timeout: DB_STATEMENT_TIMEOUT_MS,
  maxLifetimeSeconds: 60,
})

pool.on('error', (err) => {
  console.error('❌ Unexpected error on idle client:', err)
  // Do NOT call process.exit() — it kills the Vercel serverless function
})

// Separate pool for long-running export queries.
// No query_timeout or statement_timeout so large exports don't get cancelled.
// max:2 — exports are infrequent; we don't want them to starve normal requests.
const exportPool = new Pool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: env.DB_NAME,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  ssl: env.DB_SSL ? { rejectUnauthorized: false } : false,
  max: 2,
  idleTimeoutMillis: DB_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS,
  query_timeout: 0,
  statement_timeout: 0,
  maxLifetimeSeconds: 60,
})
exportPool.on('error', (err) => console.error('❌ export pool idle error:', err))


// BEGIN + SET LOCAL in a single simple-query round trip (was two). Runs on every
// tenant-scoped request, so on a remote database this saves one network hop each.
//
// statementTimeoutMs, when given, is applied with SET LOCAL as well. A transaction-mode pooler
// (Supabase port 6543) does not reliably carry the connection-level statement_timeout, while a
// transaction-scoped setting always works. Omitted for the export pool, which must stay uncapped.
async function beginTenantTransaction(client, tenantId, { statementTimeoutMs } = {}) {
  assertTenantId(tenantId)
  const timeout = Number.isInteger(statementTimeoutMs) && statementTimeoutMs > 0
    ? `; SET LOCAL statement_timeout = ${statementTimeoutMs}`
    : ''
  await client.query(`BEGIN; SET LOCAL app.tenant_id = '${tenantId}'${timeout}`)
}

const POOL_TX_OPTIONS = { statementTimeoutMs: DB_STATEMENT_TIMEOUT_MS }

export const query = (text, params) => pool.query(text, params)

export const getClient = () => pool.connect()

// Acquire a client from the export pool (no query timeout).
// Caller MUST release() in a finally block.
export const getExportClient = () => exportPool.connect()

// Execute a single query scoped to a tenant (SET LOCAL requires a transaction).
// Retries once on pool checkout timeout (ECHECKOUTTIMEOUT) after a short delay.
// options.statementTimeoutMs lets a route cap its own queries below the pool default
// (a heavy search should be cancelled long before it can hog the database CPU).
export async function tenantQuery(tenantId, text, params, options = POOL_TX_OPTIONS) {
  for (let attempt = 0; attempt <= 1; attempt++) {
    let client
    try {
      client = await pool.connect()
      await beginTenantTransaction(client, tenantId, options)
      const result = await client.query(text, params)
      await client.query('COMMIT')
      return result
    } catch (err) {
      if (client) {
        const failed = client
        client = null
        await rollbackAndRelease(failed, err)
      }
      if (err.code === 'ECHECKOUTTIMEOUT' && attempt === 0) {
        await new Promise(r => setTimeout(r, 300))
        continue
      }
      throw err
    } finally {
      if (client) client.release()
    }
  }
}

// pg queues a second client.query() issued while one is running and warns
// ("client.query() when already executing"; an error in pg 9). Routes do
// Promise.all([client.query(...), client.query(...)]) inside transactions, so
// hand callbacks a view of the client whose queries run strictly one at a time.
// A failed query does not block the ones queued behind it: they run and fail
// on their own inside the aborted transaction, as they would without the chain.
export function serializeClientQueries(client) {
  let tail = Promise.resolve()
  const query = (...args) => {
    const run = tail.then(() => client.query(...args))
    tail = run.catch(() => {})
    return run
  }
  return new Proxy(client, {
    get(target, prop) {
      if (prop === 'query') return query
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

// Manual clients (req.tGetClient / tGetExportClient) leave COMMIT/ROLLBACK to the
// route. Many routes `return res.status(4xx)` from inside the transaction, so
// the client went back to the pool still "idle in transaction"; on a frozen
// serverless instance that session then sits on a pooler slot until the DB
// reaps it. This view tracks whether the transaction is still open and, on
// release(), rolls it back first (or destroys the client if that fails).
const TX_END_RE = /^\s*(COMMIT|ROLLBACK|END)\s*;?\s*$/i
const TX_BEGIN_RE = /^\s*(BEGIN|START\s+TRANSACTION)\b/i

export function guardTransactionRelease(client) {
  let open = true
  let released = false
  const track = (args) => {
    const first = args[0]
    const text = typeof first === 'string' ? first : first?.text
    if (typeof text !== 'string') return
    if (TX_END_RE.test(text)) open = false
    else if (TX_BEGIN_RE.test(text)) open = true
  }
  const release = (destroy) => {
    if (released || destroy || !open) {
      released = true
      return client.release(destroy)
    }
    released = true
    client.query('ROLLBACK').then(
      () => client.release(),
      () => client.release(true),
    )
  }
  return new Proxy(client, {
    get(target, prop) {
      if (prop === 'release') return release
      if (prop === 'query') {
        return (...args) => {
          const result = target.query(...args)
          if (result && typeof result.then === 'function') {
            return result.then(
              (r) => { track(args); return r },
              (e) => { track(args); throw e },
            )
          }
          return result
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

// Run multiple statements in a transaction scoped to a tenant.
// cb receives a client already configured with SET LOCAL app.tenant_id.
// Retries the initial checkout once on ECHECKOUTTIMEOUT (see connectWithRetry).
export async function tenantTransaction(tenantId, cb) {
  const client = await connectWithRetry(pool)
  let released = false
  try {
    await beginTenantTransaction(client, tenantId, POOL_TX_OPTIONS)
    const result = await cb(serializeClientQueries(client))
    await client.query('COMMIT')
    return result
  } catch (err) {
    // If the original error came from a dead/dropped connection, this ROLLBACK
    // fails too — swallow that so the caller sees the real error (e.g. for
    // isDatabaseUnavailableError-style retry logic), not this one. Mirrors
    // tenantQuery's and tExportTransaction's own ROLLBACK handling above/below.
    await rollbackAndRelease(client, err)
    released = true
    throw err
  } finally {
    if (!released) client.release()
  }
}

/**
 * Middleware that provides tenant-scoped DB helpers on `req`:
 *   - req.tQuery(sql, params)  — single query with RLS context
 *   - req.tTransaction(cb)     — multi-statement transaction with RLS context
 *     cb receives a pg Client with app.tenant_id already SET LOCAL'd
 *   - req.tGetClient()         — manual client with RLS, must release yourself
 *
 * Must be mounted AFTER tenantContext (which sets req.tenantId).
 */
export function tenantDB(req, res, next) {
  const tid = req.tenantId

  req.tQuery = async (text, params, options) => {
    return tenantQuery(tid, text, params, options)
  }

  req.tTransaction = async (cb) => {
    return tenantTransaction(tid, cb)
  }

  // Acquire a client with RLS context for manual transaction control.
  // Caller MUST call client.release() in a finally block.
  // The client has BEGIN + SET LOCAL already executed.
  // Caller does COMMIT/ROLLBACK themselves.
  req.tGetClient = async () => {
    const client = await connectWithRetry(pool)
    try {
      await beginTenantTransaction(client, tid, POOL_TX_OPTIONS)
    } catch (err) {
      client.release()
      throw err
    }
    return guardTransactionRelease(client)
  }

  // Same as tGetClient but uses the no-timeout export pool.
  req.tGetExportClient = async () => {
    const client = await exportPool.connect()
    try {
      await beginTenantTransaction(client, tid)
    } catch (err) {
      client.release()
      throw err
    }
    return guardTransactionRelease(client)
  }

  // Like tTransaction but uses the no-timeout export pool.
  // Use for exports and any long-running read that legitimately exceeds 12s.
  req.tExportTransaction = async (cb) => {
    const client = await exportPool.connect()
    try {
      await beginTenantTransaction(client, tid)
      const result = await cb(serializeClientQueries(client))
      await client.query('COMMIT')
      return result
    } catch (err) {
      try { await client.query('ROLLBACK') } catch {}
      throw err
    } finally {
      client.release()
    }
  }

  next()
}

export default pool
