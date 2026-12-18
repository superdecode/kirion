import { generateCodeVariations, normalizeCodeFast, normalizeScanCode } from '../../Shared/Wms/normalizeCode'

/** Algunas etiquetas se escanean como JSON: se muestra el identificador y no el texto completo. */
export function displayCode(raw) {
  const text = String(raw ?? '')
  if (!text.startsWith('{')) return text
  try {
    const parsed = JSON.parse(text)
    return String(parsed.id ?? parsed.reference_id ?? text)
  } catch { return text }
}

/** Claves con las que se compara un codigo de caja entre Sistema, Surtido y Despacho (solo cambian / y -). */
export function codeKeys(raw) {
  const base = displayCode(raw)
  return [...new Set([normalizeScanCode(base), normalizeCodeFast(base)].filter(Boolean).flatMap((c) => generateCodeVariations(c, false)))]
}

export const keySet = (codes) => new Set(codes.flatMap(codeKeys))
export const hasKey = (set, raw) => codeKeys(raw).some((key) => set.has(key))
