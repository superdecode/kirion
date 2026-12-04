import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

const source = readFileSync(new URL('./Validacion.jsx', import.meta.url), 'utf8')
const capturedAt = '2026-03-01T06:00:00.123Z'

// Run the actual capture callbacks without mounting the rest of the order screen.
function callbackBetween(start, end) {
  const startIndex = source.indexOf(start)
  const endIndex = source.indexOf(end, startIndex + start.length)
  if (startIndex === -1 || endIndex === -1) throw new Error(`Capture callback not found: ${start}`)
  return source.slice(startIndex + start.length, endIndex)
}

function capture(callback, { matched = true, previousCount = 0 } = {}) {
  const mutate = vi.fn()
  const box = { type: 'box', boxCode: 'BOX1', displayCode: 'BOX1', expectedQty: 1 }
  const noop = () => {}
  const timestamp = Date.parse(capturedAt)
  class CaptureDate extends Date {
    constructor(value = timestamp) { super(value) }
    static now() { return timestamp }
  }
  const handler = runInNewContext(`(${callback})`, {
    Date: CaptureDate,
    canCreate: true,
    sessionId: 'session1',
    selectedUbicacion: null,
    packageMap: new Map(),
    productMap: new Map(),
    expectedCodeLimits: new Map(),
    validatedCodeCountsRef: { current: new Map([['BOX1', previousCount]]) },
    normalizeScanCode: code => code,
    normalizeCodeFast: code => code,
    findMatchedItem: () => matched ? box : null,
    findLooseCandidates: () => [box],
    getValidationCodeKey: () => 'BOX1',
    itemCountState: () => ({ countKey: 'BOX1', currentCount: previousCount, expectedLimit: 1 }),
    getRecords: data => data,
    reasonsData: [{ id: 1, nombre: 'Motivo' }],
    manualEntry: { code: 'BOX1', reasonId: '1', notes: '' },
    t: key => key,
    toast: { error: noop, warning: noop, success: noop },
    playSound: noop,
    setLastScan: noop,
    setHistory: noop,
    setCounts: noop,
    setItemCounts: noop,
    setRejectedBoxModal: noop,
    setManualEntry: noop,
    setShowManualEntry: noop,
    addEventMut: { mutate },
    addManualEventMut: { mutate },
  })
  handler('BOX1')
  expect(mutate).toHaveBeenCalledTimes(1)
  return mutate.mock.calls[0][0]
}

it.each([
  ['ok', {}],
  ['duplicate', { previousCount: 1 }],
  ['not_found', { matched: false }],
])('timestamps the %s scanner payload at capture', (result, options) => {
  const callback = callbackBetween('const doScan = useCallback(', ', [sessionId, packageMap')
  expect(capture(callback, options)).toMatchObject({ scan_result: result, scanned_at: capturedAt })
})

it('timestamps the recount payload at capture', () => {
  const callback = callbackBetween('\n  function addCodeToSession', '\n  function handleKeyDown')
  expect(capture(`function ${callback}`)).toMatchObject({ scan_result: 'ok', scanned_at: capturedAt })
})

it('timestamps the manual payload at capture', () => {
  const manualButton = callbackBetween('|| addManualEventMut.isPending}', '\n            >')
  const callback = manualButton.trim().slice('onClick={'.length, -1)
  expect(capture(callback)).toMatchObject({ manual_reason_id: 1, scanned_at: capturedAt })
})
