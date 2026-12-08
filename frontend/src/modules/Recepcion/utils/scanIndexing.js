import { generateCodeVariations, normalizeScanCode } from '../../Shared/Wms/normalizeCode'

function variantsOf(code) {
  return generateCodeVariations(normalizeScanCode(code), false)
}

/**
 * Map each code variant to the positions of the lines carrying it.
 * @param {Array<{custom_box_barcode?: string}>} lines
 * @returns {Map<string, number[]>}
 */
export function buildVariantIndex(lines) {
  const index = new Map()
  lines.forEach((line, position) => {
    if (!line.custom_box_barcode) return
    for (const variant of variantsOf(line.custom_box_barcode)) {
      const list = index.get(variant)
      if (list) list.push(position)
      else index.set(variant, [position])
    }
  })
  return index
}

/**
 * Returns a function that reuses the previous index while the barcode column is
 * unchanged. Line state flips on every scan (new array identity) but barcodes
 * do not, so the regex-heavy normalization runs once per order, not per scan.
 */
export function createVariantIndexCache() {
  let lastBarcodes = null
  let lastIndex = null
  return (lines) => {
    const barcodes = lines.map((line) => line.custom_box_barcode || '')
    const same = lastBarcodes
      && lastBarcodes.length === barcodes.length
      && lastBarcodes.every((code, i) => code === barcodes[i])
    if (!same) {
      lastBarcodes = barcodes
      lastIndex = buildVariantIndex(lines)
    }
    return lastIndex
  }
}

/**
 * Mark pending lines as validated by matching local (unsynced) scans.
 * Each scan is consumed at most once, earliest scan first, like the previous
 * O(lines x scans) implementation, but through a variant index.
 */
export function applyLocalValidationsToLines(lines, localScans) {
  if (!localScans.length) return lines

  const scanIndex = new Map()
  localScans.forEach((scan, position) => {
    for (const variant of new Set(variantsOf(scan.code))) {
      const list = scanIndex.get(variant)
      if (list) list.push(position)
      else scanIndex.set(variant, [position])
    }
  })

  const consumed = new Set()
  return lines.map((line) => {
    if (line.estado_validacion === 'validada' || !line.custom_box_barcode) return line
    let chosen = -1
    for (const variant of new Set(variantsOf(line.custom_box_barcode))) {
      for (const position of scanIndex.get(variant) || []) {
        if (consumed.has(position)) continue
        if (chosen === -1 || position < chosen) chosen = position
        break
      }
    }
    if (chosen === -1) return line

    consumed.add(chosen)
    const scan = localScans[chosen]
    return {
      ...line,
      estado_validacion: 'validada',
      validated_at: scan.scannedAt,
      validated_by_nombre: scan.scannedBy || line.validated_by_nombre,
    }
  })
}
