import { cachedGet } from '../../../core/offline/cachedGet'
import { onlyWhenOffline } from '../../../core/offline/offlineOnly'
import { changedSince } from './snapshotSignature'
import { createSignatureMap } from '../../../core/offline/signatureRegistry'
import { getOrder, getScanEvents, getNovedadTipos } from './recepcionService'

const LARGE_ORDER_THRESHOLD = 5000
const DEFAULT_LINES_LIMIT = 3000
const LARGE_ORDER_LINES_LIMIT = 50000
const DEFAULT_EVENTS_LIMIT = 2000
const LARGE_ORDER_EVENTS_LIMIT = 50000
const HEAVY_REQUEST_TIMEOUT_MS = 120000
const LARGE_ORDER_CHUNK_SIZE = 500

/**
 * @param {number} totalLines
 * @returns {{ large: boolean, linesLimit: number, eventsLimit: number }}
 */
export function validationLimits(totalLines) {
  const large = totalLines > LARGE_ORDER_THRESHOLD
  return {
    large,
    linesLimit: large ? LARGE_ORDER_LINES_LIMIT : DEFAULT_LINES_LIMIT,
    eventsLimit: large ? LARGE_ORDER_EVENTS_LIMIT : DEFAULT_EVENTS_LIMIT,
  }
}

async function requestLines(id, totalLines) {
  const { large, linesLimit } = validationLimits(totalLines)
  const base = { validation_mode: 1, lines_sort_key: 'created_at', lines_sort_dir: 'asc' }
  if (!large) return getOrder(id, { ...base, lines_limit: linesLimit })

  const pages = Math.ceil(totalLines / LARGE_ORDER_CHUNK_SIZE)
  const responses = []
  for (let page = 1; page <= pages; page += 1) {
    responses.push(await getOrder(
      id,
      { ...base, lines_page: page, lines_limit: LARGE_ORDER_CHUNK_SIZE },
      { timeout: HEAVY_REQUEST_TIMEOUT_MS },
    ))
  }
  const first = responses[0]
  return {
    ...first,
    lines: responses.flatMap((response) => response.lines || []),
    lines_meta: { ...first.lines_meta, page: 1, limit: linesLimit },
  }
}

async function requestEvents(id, totalLines) {
  const { large, eventsLimit } = validationLimits(totalLines)
  // fresh=1 skips the server's 12 s shared copy: this download happens only when the
  // change probe saw new scans, and an older copy could predate them.
  const base = { resultados: 'correcto', compact: 1, fresh: 1 }
  if (!large) return getScanEvents(id, { ...base, limit: eventsLimit })

  const events = []
  let page = 1
  while (events.length < eventsLimit) {
    const response = await getScanEvents(
      id,
      { ...base, limit: LARGE_ORDER_CHUNK_SIZE, page },
      { timeout: HEAVY_REQUEST_TIMEOUT_MS },
    )
    events.push(...(response.events || []))
    if (!response.truncated || response.events.length === 0) break
    page += 1
  }
  return { events, truncated: events.length >= eventsLimit }
}

// Large orders can refetch often: write the snapshot in the background and
// only when the payload changed, so the read path never waits for a multi-MB put.
// The map is registered so clearSnapshots resets it together with the stored copies.
const signatures = createSignatureMap()
const heavyWrite = (key) => {
  const shouldWrite = changedSince(signatures, key)
  return { writeInBackground: true, shouldWrite, onWritten: shouldWrite.record }
}

// Network first; the stored copy answers only while the app is offline.
export const fetchValidationSummary = (id, opts) =>
  cachedGet(`recepcion:summary:${id}`, () => getOrder(id, { validation_mode: 1, include_lines: 0 }), onlyWhenOffline(opts))

export const fetchValidationLines = (id, totalLines, opts) =>
  cachedGet(`recepcion:lines:${id}`, () => requestLines(id, totalLines), onlyWhenOffline({ ...heavyWrite(`recepcion:lines:${id}`), ...opts }))

export const fetchValidationEvents = (id, totalLines, opts) =>
  cachedGet(`recepcion:events:${id}`, () => requestEvents(id, totalLines), onlyWhenOffline({ ...heavyWrite(`recepcion:events:${id}`), ...opts }))

export const fetchNovedadTipos = (opts) =>
  cachedGet('recepcion:novedad-tipos', () => getNovedadTipos(), opts)
