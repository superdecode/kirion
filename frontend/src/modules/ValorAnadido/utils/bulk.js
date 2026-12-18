/** Aplica una accion orden por orden: una falla no detiene las demas. */
export async function runEach(rows, action) {
  const results = []
  for (const row of rows) {
    try {
      const res = await action(row)
      results.push(res.data.results?.[0] ?? res.data)
    } catch {
      results.push({ obc: row.obc, ok: false, code: 'error' })
    }
  }
  return results
}
