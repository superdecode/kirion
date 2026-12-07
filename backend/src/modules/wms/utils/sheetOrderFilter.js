// Filtra una hoja CSV enorme (cientos de miles de filas) en streaming y devuelve solo
// el encabezado mas las filas que contienen un codigo. Evita bajar/cachear la hoja
// completa (decenas de MB) para buscar una sola orden de salida.

export function normalizeLookupCode(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9_/-]/g, '')
}

export const MAX_LOOKUP_CODES = 50
const MIN_CODE_LEN = 4
const MAX_CODE_LEN = 100

/** Parses a comma-separated `code` query value into unique, normalized, plausible codes. */
export function parseLookupCodes(value) {
  const codes = String(value ?? '').split(',').map(normalizeLookupCode)
    .filter((c) => c.length >= MIN_CODE_LEN && c.length <= MAX_CODE_LEN)
  return [...new Set(codes)].slice(0, MAX_LOOKUP_CODES)
}

/**
 * @param {AsyncIterable<Uint8Array>} chunks cuerpo de la respuesta
 * @param {string|string[]} codes uno o varios codigos ya normalizados (normalizeLookupCode)
 * @returns {Promise<string>} encabezado + filas que contienen alguno, separadas por \n
 */
export async function filterCsvStreamByCode(chunks, codes) {
  const list = (Array.isArray(codes) ? codes : [codes]).filter(Boolean)
  if (list.length === 0) throw new Error('Codigo requerido')
  const decoder = new TextDecoder('utf-8')
  const out = []
  let header = null
  let carry = ''

  const handleLine = (rawLine) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (header === null) { header = line; return }
    if (!line) return
    const upper = line.toUpperCase()
    if (list.some((code) => upper.includes(code))) out.push(line)
  }

  const consume = (text) => {
    const data = carry + text
    let start = 0
    let idx
    while ((idx = data.indexOf('\n', start)) !== -1) {
      handleLine(data.slice(start, idx))
      start = idx + 1
    }
    carry = data.slice(start)
  }

  for await (const chunk of chunks) consume(decoder.decode(chunk, { stream: true }))
  consume(decoder.decode())
  if (carry) handleLine(carry)

  return [header ?? '', ...out].join('\n') + '\n'
}
