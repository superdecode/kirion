/**
 * Nombres de personas en tipo titulo ("JOSE ANDRES alvarez" -> "Jose Andres Alvarez").
 * Particulas (de, del, la, los, y...) quedan en minuscula salvo al inicio; numerales romanos quedan en mayuscula;
 * se respeta el apostrofo (O'Brien) y el guion (Perez-Gil). Los acentos no se tocan.
 */
const PARTICLES = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'da', 'das', 'do', 'dos', 'di', 'van', 'von', 'der', 'den', 'bin', 'al'])
const ROMAN = /^(ii|iii|iv|vi|vii|viii|ix|xi|xii)$/i

const cap = (w) => (w ? w.charAt(0).toLocaleUpperCase('es') + w.slice(1).toLocaleLowerCase('es') : w)
const capParts = (token) => token.split(/(['’\-])/).map((part, i, all) => (/['’\-]/.test(part) ? part : (all[i - 1] === "'" || all[i - 1] === '’') && part.length === 1 ? part.toLocaleLowerCase('es') : cap(part))).join('')

export function toTitleCase(value) {
  if (value === null || value === undefined) return value
  const words = String(value).trim().replace(/\s+/g, ' ').split(' ').filter(Boolean)
  return words.map((w, i) => {
    const lower = w.toLocaleLowerCase('es')
    if (i > 0 && PARTICLES.has(lower)) return lower
    if (ROMAN.test(w)) return w.toLocaleUpperCase('es')
    return capParts(w)
  }).join(' ')
}

/** Igual que toTitleCase pero vacio queda como null (para columnas opcionales). */
export const toTitleCaseOrNull = (value) => {
  const out = toTitleCase(value)
  return out ? out : null
}
