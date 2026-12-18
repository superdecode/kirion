// Copia comprimida (gzip) en memoria de las hojas de calculo que no caben en el cache de texto del proxy.
//
// La hoja de salidas pesa ~64 MB como CSV pero ~3.6 MB comprimida. Antes no se guardaba en ninguna parte
// (el cache de texto topa en 1.5 MB y el de la base de datos tambien), asi que cada pantalla que la abria
// la descargaba de Google (6-40 s) y volvia a comprimirla. Se guarda SOLO en memoria: guardarla en la base
// de datos reabriria el problema de egress que ya se tuvo con esta misma tabla.
import zlib from 'node:zlib'
import { promisify } from 'node:util'

const gzipAsync = promisify(zlib.gzip)
const gunzipAsync = promisify(zlib.gunzip)

export const GZ_FRESH_MS = 5 * 60 * 1000
// Pasado este tiempo se sirve la copia vieja y se renueva por detras; mas alla de GZ_STALE_MAX_MS
// la copia ya no sirve para operar (solo como ultimo recurso si Google falla).
export const GZ_STALE_MAX_MS = 15 * 60 * 1000
export const GZ_LAST_RESORT_MS = 24 * 60 * 60 * 1000
export const GZ_MAX_TOTAL_BYTES = 40_000_000

export const compressText = (text) => gzipAsync(Buffer.from(String(text), 'utf8'), { level: 4 })
export const decompressToText = async (gz) => (await gunzipAsync(gz)).toString('utf8')

/** 'fresh' | 'stale' (servir y renovar) | 'expired' (hay que descargar) para una copia de edad `ageMs`. */
export function classifyAge(ageMs) {
  if (ageMs < GZ_FRESH_MS) return 'fresh'
  if (ageMs < GZ_STALE_MAX_MS) return 'stale'
  return 'expired'
}

export function createGzCache({ now = Date.now, maxBytes = GZ_MAX_TOTAL_BYTES } = {}) {
  const entries = new Map()
  const total = () => [...entries.values()].reduce((sum, e) => sum + e.gz.length, 0)
  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return null
      const ageMs = now() - entry.fetchedAt
      if (ageMs >= GZ_LAST_RESORT_MS) { entries.delete(key); return null }
      entry.lastAccessedAt = now()
      return { ...entry, ageMs, state: classifyAge(ageMs) }
    },
    set(key, { gz, rowCount }) {
      if (gz.length > maxBytes) return false
      entries.set(key, { gz, rowCount, fetchedAt: now(), lastAccessedAt: now() })
      // Si no cabe todo, salen primero las copias menos usadas.
      const byUse = [...entries.entries()].sort((a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt)
      for (const [k] of byUse) {
        if (total() <= maxBytes) break
        if (k !== key) entries.delete(k)
      }
      return true
    },
    size: () => entries.size,
  }
}
