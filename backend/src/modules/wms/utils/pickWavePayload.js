export function validateWavesPayload(body) {
  const waves = body?.waves
  if (!Array.isArray(waves) || waves.length === 0 || waves.length > 500) {
    return { ok: false, error: 'Envía entre 1 y 500 olas' }
  }
  const seen = new Set()
  for (const wave of waves) {
    if (!wave?.destination || !Array.isArray(wave.orders) || wave.orders.length === 0 || wave.orders.length > 500) {
      return { ok: false, error: 'Cada ola necesita destino y entre 1 y 500 órdenes' }
    }
    for (const order of wave.orders) {
      const boxesOk = Array.isArray(order?.boxes) && order.boxes.length > 0 && order.boxes.length <= 500
        && order.boxes.every((b) => typeof b === 'string' && b.length > 0)
      if (typeof order?.obc !== 'string' || !order.obc || !boxesOk) return { ok: false, error: 'Orden o cajas inválidas' }
      if (seen.has(order.obc)) return { ok: false, error: `La orden ${order.obc} está repetida` }
      seen.add(order.obc)
    }
  }
  return { ok: true }
}
