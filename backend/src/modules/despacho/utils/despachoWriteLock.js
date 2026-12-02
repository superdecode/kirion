import { tenantLockKey } from '../../../shared/utils/tenantLock.js'

export function lockDespachoWrites(client, tenantId) {
  return client.query('SELECT pg_advisory_xact_lock($1::bigint)', [tenantLockKey(tenantId, 'despacho-folio')])
}
