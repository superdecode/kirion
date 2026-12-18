// Misma regla que backend/src/modules/wms/utils/valorAnadido.js (parseOrderList): saltos de linea,
// comas, punto y coma, tabulaciones y espacios; sin vacios ni duplicados (sin distinguir mayusculas).
export function parseOrderList(input) {
  const raw = Array.isArray(input) ? input.join('\n') : String(input ?? '')
  const seen = new Set()
  const out = []
  for (const token of raw.split(/[\s,;]+/)) {
    const code = token.trim()
    if (!code) continue
    const key = code.toUpperCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(code)
  }
  return out
}
