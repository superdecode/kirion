// Random id that identifies this browser/device in the server's session registry.
// Survives logout on purpose: logging in again on the same device must not look like
// a second device.
const KEY = 'wms-device-id'

function randomId() {
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function getDeviceId() {
  try {
    const existing = localStorage.getItem(KEY)
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing
    const fresh = randomId()
    localStorage.setItem(KEY, fresh)
    return fresh
  } catch {
    // Storage blocked: a per-load id still avoids treating the device as unknown.
    return randomId()
  }
}
