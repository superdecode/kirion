const MAX_SCAN_AGE_MS = 7 * 24 * 60 * 60 * 1000
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
const ISO_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/

export function parseScannedAt(value) {
  if (typeof value !== 'string') return null
  const match = ISO_TIMESTAMP.exec(value)
  if (!match) return null

  const [timestamp, date] = match
  if (timestamp !== value) return null
  // Date parsing can roll an impossible calendar day into the next month.
  const calendarDay = new Date(`${date}T00:00:00Z`)
  if (!Number.isFinite(calendarDay.getTime()) || calendarDay.toISOString().slice(0, 10) !== date) return null

  const scannedAt = new Date(timestamp)
  const age = Date.now() - scannedAt.getTime()
  if (!Number.isFinite(age) || age > MAX_SCAN_AGE_MS || age < -MAX_CLOCK_SKEW_MS) return null

  return scannedAt.toISOString()
}
