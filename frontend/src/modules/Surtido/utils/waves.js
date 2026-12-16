import { normalizeCodeFast } from '../../Shared/Wms/normalizeCode'

export const DEFAULT_WAVE_CONFIG = Object.freeze({
  minBoxesPerOrder: 1,
  maxBoxesPerOrder: 2,
  maxBoxesPerWave: 60,
  maxOrdersPerWave: 30,
})

export const NO_LOCATION = 'SIN UBICACIÓN'

const toInt = (value, fallback) => Math.max(1, Number.parseInt(value, 10) || fallback)

export function sanitizeWaveConfig(config = {}) {
  const minBoxesPerOrder = toInt(config.minBoxesPerOrder, DEFAULT_WAVE_CONFIG.minBoxesPerOrder)
  const maxBoxesPerOrder = Math.max(minBoxesPerOrder, toInt(config.maxBoxesPerOrder, DEFAULT_WAVE_CONFIG.maxBoxesPerOrder))
  return {
    minBoxesPerOrder,
    maxBoxesPerOrder,
    // A wave must always fit at least one order of the largest accepted size.
    maxBoxesPerWave: Math.max(maxBoxesPerOrder, toInt(config.maxBoxesPerWave, DEFAULT_WAVE_CONFIG.maxBoxesPerWave)),
    maxOrdersPerWave: toInt(config.maxOrdersPerWave, DEFAULT_WAVE_CONFIG.maxOrdersPerWave),
    mixDestinations: config.mixDestinations === true,
  }
}

/** One entry per physical box; a repeated sheet row (quantity > 1) yields repeated codes. */
export function orderBoxCodes(order) {
  return (order?.packageList || []).flatMap((pkg) => {
    const code = String(pkg.customizeCode || pkg.boxType || pkg.boxCode || '').trim()
    if (!code) return []
    return Array(Math.max(1, Number(pkg.quantity) || 1)).fill(code)
  })
}

/**
 * Splits eligible orders into waves, one destination each unless `mixDestinations` is on. `blocked` holds the orders that
 * are already assigned, validated or inside another wave.
 */
export function buildWaves(orders, rawConfig, blocked = new Set()) {
  const config = sanitizeWaveConfig(rawConfig)
  const skipped = { blocked: 0, size: 0 }
  const groups = new Map()

  for (const order of orders || []) {
    if (blocked.has(order.outboundOrderNo)) { skipped.blocked += 1; continue }
    const boxes = orderBoxCodes(order)
    // A row without a box code would make the order look smaller than it is.
    if ((order.packageList || []).some((p) => !String(p.customizeCode || p.boxType || p.boxCode || '').trim())) {
      skipped.size += 1
      continue
    }
    if (boxes.length < config.minBoxesPerOrder || boxes.length > config.maxBoxesPerOrder) { skipped.size += 1; continue }
    const destination = String(order.receiverName || '').trim() || '—'
    const group = config.mixDestinations ? '' : destination
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push({ obc: order.outboundOrderNo, destination, boxes })
  }

  const waves = []
  for (const group of [...groups.keys()].sort()) {
    let current = null
    // Same destination stays together even inside a mixed wave.
    const sorted = groups.get(group).sort((a, b) => a.destination.localeCompare(b.destination) || a.obc.localeCompare(b.obc))
    for (const order of sorted) {
      const full = current && (
        current.orders.length >= config.maxOrdersPerWave
        || current.boxCount + order.boxes.length > config.maxBoxesPerWave
      )
      if (!current || full) {
        current = { key: `${group}#${waves.length + 1}`, destination: '', orders: [], boxCount: 0 }
        waves.push(current)
      }
      current.orders.push({ obc: order.obc, destination: order.destination, boxes: order.boxes })
      current.destination = [...new Set(current.orders.map((o) => o.destination))].join(', ')
      current.boxCount += order.boxes.length
    }
  }
  return { waves, skipped }
}

export function compareLocations(a, b) {
  if (a === b) return 0
  if (a === NO_LOCATION) return 1
  if (b === NO_LOCATION) return -1
  return String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' })
}

export const locationKey = (code) => normalizeCodeFast(code) || String(code).trim().toUpperCase()

/** Summary (boxes per order) and the walk list sorted by location. */
export function buildPickList(wave, locations) {
  const summary = wave.orders.map((order, i) => ({
    seq: i + 1, obc: order.obc, destination: order.destination || '', boxCount: order.boxes.length,
  }))
  const rows = wave.orders
    .flatMap((order, i) => order.boxes.map((code) => ({
      seq: i + 1,
      obc: order.obc,
      code,
      location: locations.get(locationKey(code)) || NO_LOCATION,
    })))
    .sort((a, b) => compareLocations(a.location, b.location) || a.seq - b.seq || a.code.localeCompare(b.code))
  return { summary, rows }
}

/** Orders with at least one box without a known location, with the boxes that are missing. */
export function findUnlocated(waves, locations) {
  return waves.flatMap((wave) => wave.orders.flatMap((order) => {
    const missing = order.boxes.filter((code) => !locations.get(locationKey(code)))
    return missing.length ? [{ obc: order.obc, destination: wave.destination, missing }] : []
  }))
}
