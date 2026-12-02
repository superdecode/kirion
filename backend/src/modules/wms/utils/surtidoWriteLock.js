import { tenantLockKey } from '../../../shared/utils/tenantLock.js'

export function lockSurtidoWrites(client, tenantId) {
  return client.query('SELECT pg_advisory_xact_lock($1::bigint)', [tenantLockKey(tenantId, 'surtido-import')])
}

// Entrega la respuesta del alta de sesion despues de confirmar la transaccion.
export async function runSurtidoSessionCreation(req, res, handler) {
  const { status, body } = await req.tTransaction(async (client) => {
    await lockSurtidoWrites(client, req.tenantId)
    const tQuery = (sql, params) => client.query(sql, params)
    const reply = (status, body) => ({ status, body })
    return handler(tQuery, reply)
  })
  return res.status(status).json(body)
}
