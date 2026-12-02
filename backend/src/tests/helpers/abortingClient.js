import { vi } from 'vitest'

/**
 * Cliente falso que imita a PostgreSQL: tras un error dentro de una transaccion,
 * toda sentencia (salvo ROLLBACK, o ROLLBACK TO de un savepoint existente) falla con
 * 'current transaction is aborted'. `collisions` es cuantos INSERT INTO tarimas
 * chocan con el indice unico (23505).
 */
export function makeAbortingClient({ collisions = 0, handlers = [] } = {}) {
  const state = { aborted: false, savepoints: [], remaining: collisions, log: [], inserted: [], seq: 0 }
  const fail = (message, code) => {
    state.aborted = true
    throw Object.assign(new Error(message), code ? { code } : {})
  }
  const query = vi.fn(async (sql, params) => {
    const text = sql.replace(/\s+/g, ' ').trim()
    state.log.push(text)
    if (/^ROLLBACK TO SAVEPOINT (\w+)/.test(text)) {
      const name = text.match(/^ROLLBACK TO SAVEPOINT (\w+)/)[1]
      if (!state.savepoints.includes(name)) throw new Error(`savepoint "${name}" does not exist`)
      state.aborted = false
      return { rows: [] }
    }
    if (/^(ROLLBACK|COMMIT)$/.test(text)) return { rows: [] }
    if (state.aborted) throw new Error('current transaction is aborted, commands ignored until end of transaction block')
    if (/^SAVEPOINT (\w+)/.test(text)) { state.savepoints.push(text.split(' ')[1]); return { rows: [] } }
    if (/^RELEASE SAVEPOINT/.test(text)) return { rows: [] }
    if (text.includes('MAX(CAST')) return { rows: [{ max_seq: state.seq }] }
    if (text.includes('INSERT INTO tarimas')) {
      if (state.remaining > 0) {
        state.remaining -= 1
        return fail('duplicate key value violates unique constraint', '23505')
      }
      state.seq += 1
      state.inserted.push(params[0])
      return { rows: [{ id: state.inserted.length, codigo: params[0] }] }
    }
    for (const handler of handlers) {
      const result = handler(text, params, state)
      if (result) return result
    }
    return { rows: [] }
  })
  return { client: { query }, state }
}
