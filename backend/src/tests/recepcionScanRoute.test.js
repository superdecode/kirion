import { describe, expect, it, vi } from 'vitest'
import router from '../modules/recepcion/routes/validacion.routes.js'
import { makeRes } from './helpers/despachoImportFakes.js'

const handler = router.stack
  .find(({ route }) => route?.path === '/orders/:id/scan' && route.methods.post)
  .route.stack.at(-1).handle

const PENDING = { id: 'l1', sku: 'S1', custom_box_barcode: 'CAJA-1', estado_validacion: 'pendiente' }
const VALIDATED = { ...PENDING, estado_validacion: 'validada' }

async function scan({ exact = [], normalized = [], previous = [], orderExists = true } = {}) {
  const query = vi.fn(async (sql) => {
    if (sql.includes('FROM inbound_lines l') && sql.includes('FOR UPDATE')) {
      return { rows: sql.includes('REGEXP_REPLACE') ? normalized : exact }
    }
    if (sql.includes('FROM inbound_scan_events e')) return { rows: previous }
    if (sql.includes('WITH upd AS')) return { rows: [{ id: 'e1', resultado: 'correcto' }] }
    if (sql.includes('SELECT 1 FROM inbound_orders') && !sql.includes('FOR UPDATE')) return { rows: orderExists ? [{}] : [] }
    if (sql.includes('FROM inbound_orders o')) return { rows: [{ total_cajas: 3, validas: 1, faltantes: 0, forzadas: 0 }] }
    if (sql.includes('UPDATE inbound_orders')) return { rows: [{ id: 'o1' }] }
    return { rows: [] }
  })
  const req = {
    tenantId: 't1', params: { id: 'o1' }, user: { id: 7 }, fullUser: { nombre_completo: 'Op' },
    body: { codigo_escaneado: 'caja-1' }, tTransaction: (cb) => cb({ query }),
  }
  const res = makeRes()
  await handler(req, res)
  return { query, res }
}

const ran = (query, needle) => query.mock.calls.filter(([sql]) => sql.includes(needle)).length

describe('POST /orders/:id/scan', () => {
  it('validates a pending line through the exact-match fast path', async () => {
    const { query, res } = await scan({ exact: [PENDING] })
    expect(res.body.resultado).toBe('correcto')
    expect(ran(query, 'REGEXP_REPLACE')).toBe(0)
    expect(ran(query, 'FROM inbound_scan_events e')).toBe(0)
    expect(ran(query, 'WITH upd AS')).toBe(1)
    expect(ran(query, 'SELECT 1 FROM inbound_orders WHERE id=$1 AND tenant_id=$2 FOR UPDATE')).toBe(1)
    const existenceChecks = query.mock.calls.filter(([sql]) => sql.includes('SELECT 1 FROM inbound_orders') && !sql.includes('FOR UPDATE'))
    expect(existenceChecks).toHaveLength(0)
  })

  it('falls back to the normalized match when the exact match finds nothing', async () => {
    const { query, res } = await scan({ normalized: [PENDING] })
    expect(res.body.resultado).toBe('correcto')
    expect(ran(query, 'REGEXP_REPLACE')).toBeGreaterThan(0)
  })

  it('reports a duplicate when the matching line is already validated', async () => {
    const { res, query } = await scan({ normalized: [VALIDATED], previous: [{ id: 'p', codigo_escaneado: 'CAJA-1' }] })
    expect(res.body.resultado).toBe('duplicado')
    expect(ran(query, 'WITH upd AS')).toBe(0)
  })

  it('reports not found for an unknown code on an existing order', async () => {
    const { res } = await scan()
    expect(res.body.resultado).toBe('no_encontrado')
  })

  it('returns 404 when the order does not exist', async () => {
    const { res } = await scan({ orderExists: false })
    expect(res.statusCode).toBe(404)
  })
})
