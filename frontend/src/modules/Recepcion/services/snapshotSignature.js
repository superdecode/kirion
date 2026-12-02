/**
 * Cheap change detector for large order payloads: length of the JSON plus an
 * FNV-1a hash. Equal signatures mean the stored copy is already current.
 * @param {unknown} data
 * @returns {string}
 */
export function payloadSignature(data) {
  const json = JSON.stringify(data) ?? ''
  let hash = 0x811c9dc5
  for (let i = 0; i < json.length; i += 1) {
    hash ^= json.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${json.length}:${(hash >>> 0).toString(16)}`
}

const REWRITE_AFTER_MS = 5 * 60 * 1000

/**
 * Returns a `shouldWrite(data)` predicate bound to a signature map: true the
 * first time, whenever the payload changed for that key, and at least every 5
 * minutes (the stored copy may have been cleared meanwhile, e.g. on logout).
 * The predicate does NOT record anything: call `.record(data)` once the write
 * succeeded (cachedGet's onWritten), so a failed background write is retried.
 * @param {Map<string, { sig: string, at: number }>} signatures
 * @param {string} key
 * @param {() => number} [now]
 */
export function changedSince(signatures, key, now = Date.now) {
  const shouldWrite = (data) => {
    const prev = signatures.get(key)
    if (!prev) return true
    return !(prev.sig === payloadSignature(data) && now() - prev.at < REWRITE_AFTER_MS)
  }
  shouldWrite.record = (data) => {
    signatures.set(key, { sig: payloadSignature(data), at: now() })
  }
  return shouldWrite
}
