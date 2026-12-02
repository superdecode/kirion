import { describe, it, expect } from 'vitest'
import es from '../stores/locales/es.js'
import zh from '../stores/locales/zh.js'
import {
  canContinue, canCommit, confirmText, rejectedRowsForDownload, rowCountError, errorText, requestErrorCode,
  commitNeedsCheck, resultNeedsCheck, resultTotals, isPreviewData, isCommitData,
  GROUP_ERROR_CODES, FILE_ERROR_CODES, REQUEST_ERROR_CODES, MAX_IMPORT_ROWS, hasPendingSync,
  payloadBytes, isPayloadTooLarge, isFileTooLarge, MAX_REQUEST_BYTES, MAX_FILE_BYTES, checkBeforeRetryText,
} from './importFlow'
import { buildRejectedWorkbook } from './rejectedWorkbook'
import { rowsFromWorkbook, readWorkbook } from './parseSheet'
import * as XLSX from 'xlsx'

const t = (key) => es[key] || key

const fileRow = (row, extra = {}) => ({ row, referencia: '', codigo: `00${row}`, ...extra })
const group = (rowNumbers, errors = []) => ({
  key: `k${rowNumbers[0]}`, reference: null, rowNumbers, valid: errors.length === 0, errors,
})

describe('canContinue', () => {
  it('requires at least one valid record', () => {
    expect(canContinue({ records: 0 })).toBe(false)
    expect(canContinue({ records: 1 })).toBe(true)
    expect(canContinue(undefined)).toBe(false)
  })
})

describe('canCommit', () => {
  const ready = { summary: { records: 1 }, acknowledged: true, sending: false, offline: false }

  it('enables the import only when everything is ready', () => {
    expect(canCommit(ready)).toBe(true)
  })

  it('stays disabled until the operator acknowledges it cannot be undone', () => {
    expect(canCommit({ ...ready, acknowledged: false })).toBe(false)
    expect(canCommit({ ...ready, acknowledged: undefined })).toBe(false)
  })

  it('stays disabled while sending, offline or without valid records', () => {
    expect(canCommit({ ...ready, sending: true })).toBe(false)
    expect(canCommit({ ...ready, offline: true })).toBe(false)
    expect(canCommit({ ...ready, summary: { records: 0 } })).toBe(false)
    expect(canCommit({ ...ready, summary: undefined })).toBe(false)
  })
})

describe('confirmText', () => {
  it('uses the exact confirmation sentence', () => {
    expect(confirmText(t, { records: 3, rows: 12, rejectedRows: 2 }))
      .toBe('Se van a importar 3 registros (12 filas). Esta acción no se puede deshacer.')
  })

  it('fills both numbers in Chinese', () => {
    const text = confirmText((key) => zh[key] || key, { records: 3, rows: 12 })
    expect(text).toContain('3')
    expect(text).toContain('12')
    expect(text).not.toMatch(/[{}]/)
  })
})

describe('rejectedRowsForDownload', () => {
  const rows = [fileRow(2), fileRow(3), fileRow(4), fileRow(5)]

  it('keeps only the rows of rejected groups, with their values and a reason', () => {
    const groups = [group([2]), group([3, 4], [{ row: 3, field: 'codigo', code: 'ALREADY_REGISTERED' }])]
    const result = rejectedRowsForDownload(rows, groups, t)
    expect(result.map((r) => r.codigo)).toEqual(['003', '004'])
    expect(result[0]).toEqual({
      referencia: '', codigo: '003',
      [t('import.download.reason')]: `codigo: ${t('import.error.ALREADY_REGISTERED')}`,
    })
    expect(result[1][t('import.download.reason')]).toContain('Fila 3, codigo')
    expect(result[1][t('import.download.reason')]).toContain(t('import.reason.groupRejected'))
  })

  it('uses rowNumbers, not the row cited by an error of another group', () => {
    const groups = [group([2], [{ row: 5, field: 'fecha_hora', code: 'BAD_DATE' }]), group([5])]
    const result = rejectedRowsForDownload(rows, groups, t)
    expect(result.map((r) => r.codigo)).toEqual(['002'])
    expect(result[0][t('import.download.reason')]).toContain('Fila 5')
  })

  it('keeps file order and does not modify the input', () => {
    const groups = [
      group([5], [{ row: 5, field: null, code: 'NOT_PROCESSED' }]),
      group([2], [{ row: 2, field: null, code: 'IMPORT_FAILED' }]),
    ]
    const snapshot = structuredClone(rows)
    const result = rejectedRowsForDownload(rows, groups, t)
    expect(result.map((r) => r.codigo)).toEqual(['002', '005'])
    expect(result[0][t('import.download.reason')]).toBe(t('import.error.IMPORT_FAILED'))
    expect(rows).toEqual(snapshot)
  })

  it('bounds the reason of a row when its group has thousands of errors', () => {
    const many = Array.from({ length: MAX_IMPORT_ROWS - 1 }, (_, i) => ({ row: i + 3, field: 'codigo', code: 'BAD_CODE' }))
    const groups = [group([2, 3], many)]
    const [first] = rejectedRowsForDownload(rows, groups, t)
    expect(first[t('import.download.reason')].length).toBeLessThan(1000)
    expect(first[t('import.download.reason')]).toContain(String(many.length - 3))
  })

  it('ignores valid groups completely', () => {
    expect(rejectedRowsForDownload(rows, [group([2, 3])], t)).toEqual([])
  })
})

describe('buildRejectedWorkbook', () => {
  it('writes every value as text so codes survive a new upload', () => {
    const records = [{ referencia: '', codigo: '00123456789012345678', motivo: 'x' }]
    const written = XLSX.write(buildRejectedWorkbook(records), { type: 'array', bookType: 'xlsx' })
    const workbook = readWorkbook(written)
    expect(workbook.Sheets.Datos.B2).toMatchObject({ t: 's', v: '00123456789012345678' })
    const { rows, errors } = rowsFromWorkbook(workbook, [
      { key: 'referencia', required: false }, { key: 'codigo', required: true },
    ])
    expect(errors).toEqual([])
    expect(rows[0].codigo).toBe('00123456789012345678')
  })
})

describe('rowCountError', () => {
  it('rejects empty files and files over the limit', () => {
    expect(rowCountError([])).toBe('NO_ROWS')
    expect(rowCountError(new Array(MAX_IMPORT_ROWS + 1).fill({}))).toBe('TOO_MANY_ROWS')
    expect(rowCountError(new Array(MAX_IMPORT_ROWS).fill({}))).toBeNull()
  })
})

describe('payload size guards', () => {
  it('measures the JSON byte size of a payload, counting multibyte text', () => {
    expect(payloadBytes({ a: 'x' })).toBe(new TextEncoder().encode('{"a":"x"}').length)
    expect(payloadBytes({ a: '牛' })).toBe(new TextEncoder().encode('{"a":"牛"}').length)
  })

  it('flags payloads over the limit and files over 10 MB', () => {
    expect(isPayloadTooLarge({ rows: ['x'.repeat(MAX_REQUEST_BYTES)] })).toBe(true)
    expect(isPayloadTooLarge({ rows: ['x'] })).toBe(false)
    expect(MAX_REQUEST_BYTES).toBe(4000000)
    expect(isFileTooLarge({ size: MAX_FILE_BYTES + 1 })).toBe(true)
    expect(isFileTooLarge({ size: MAX_FILE_BYTES })).toBe(false)
    expect(MAX_FILE_BYTES).toBe(10 * 1024 * 1024)
  })

  it('has texts for the new codes', () => {
    for (const code of ['REQUEST_TOO_LARGE', 'FILE_TOO_LARGE', 'PERMISSION_DENIED']) {
      expect([...FILE_ERROR_CODES, ...REQUEST_ERROR_CODES]).toContain(code)
    }
  })
})

describe('errorText', () => {
  it('translates every known code in both locales', () => {
    const codes = [...GROUP_ERROR_CODES, ...FILE_ERROR_CODES, ...REQUEST_ERROR_CODES, 'UNKNOWN']
    for (const code of codes) {
      expect(es[`import.error.${code}`], `es ${code}`).toBeTruthy()
      expect(zh[`import.error.${code}`], `zh ${code}`).toBeTruthy()
    }
  })

  it('falls back to a generic text for unknown codes', () => {
    expect(errorText(t, 'SOMETHING_NEW')).toBe(es['import.error.UNKNOWN'])
    expect(errorText(t, undefined)).toBe(es['import.error.UNKNOWN'])
    expect(errorText(t, 'toString')).toBe(es['import.error.UNKNOWN'])
  })

  it('uses the keys given by the module definition', () => {
    expect(errorText(() => 'texto', 'OWN_CODE', { OWN_CODE: 'x.y' })).toBe('texto')
  })
})

describe('request and commit outcomes', () => {
  it('reads the server code, or tells apart a missing answer', () => {
    expect(requestErrorCode({ response: { status: 400, data: { code: 'NO_ROWS' } } })).toBe('NO_ROWS')
    expect(requestErrorCode({ response: { status: 500, data: {} } })).toBe('UNKNOWN')
    expect(requestErrorCode({ response: { status: 413, data: '<html>Request Entity Too Large</html>' } }))
      .toBe('REQUEST_TOO_LARGE')
    expect(requestErrorCode({ response: { status: 403, data: {} } })).toBe('PERMISSION_DENIED')
    expect(requestErrorCode({ response: { status: 401, data: '' } })).toBe('PERMISSION_DENIED')
    expect(requestErrorCode({ response: { status: 403, data: { code: 'NO_ROWS' } } })).toBe('NO_ROWS')
    expect(requestErrorCode(new Error('timeout'))).toBe('NO_RESPONSE')
  })

  it('asks to check the records unless the server refused the request', () => {
    expect(commitNeedsCheck(new Error('Network Error'))).toBe(true)
    expect(commitNeedsCheck({ response: { status: 500 } })).toBe(true)
    expect(commitNeedsCheck({ response: { status: 504 } })).toBe(true)
    expect(commitNeedsCheck({ response: { status: 408 } })).toBe(true)
    expect(commitNeedsCheck({ response: { status: 400 } })).toBe(false)
    expect(commitNeedsCheck({ response: { status: 403 } })).toBe(false)
  })

  it('asks to check the records for IMPORT_FAILED and NOT_PROCESSED groups', () => {
    const withCode = (code) => ({ rejected: [group([2], [{ row: 2, field: null, code }])] })
    expect(resultNeedsCheck(withCode('IMPORT_FAILED'))).toBe(true)
    expect(resultNeedsCheck(withCode('NOT_PROCESSED'))).toBe(true)
    expect(resultNeedsCheck(withCode('BAD_DATE'))).toBe(false)
    expect(resultNeedsCheck({ rejected: [] })).toBe(false)
  })

  it('totals the commit result', () => {
    const result = { created: [{ rows: 2 }, { rows: 3 }], rejected: [group([7, 8], [{}])] }
    expect(resultTotals(result)).toEqual({ records: 2, rows: 5, rejectedRows: 2 })
  })

  it('recognizes malformed server data', () => {
    expect(isPreviewData({ groups: [], summary: {} })).toBe(true)
    expect(isPreviewData(undefined)).toBe(false)
    expect(isCommitData({ created: [], rejected: [] })).toBe(true)
    expect(isCommitData('<html>')).toBe(false)
  })
})

describe('hasPendingSync', () => {
  const queues = { queue: [{ kind: 'scan' }], moduleQueue: [{ type: 'recepcion_scan' }, { type: 'inventario_session' }] }

  it('blocks importing while this device holds unsynced module captures by type', () => {
    expect(hasPendingSync(queues, { pendingQueueTypes: ['inventario_session'] })).toBe(true)
  })

  it('blocks on scan queue items matched by kind', () => {
    expect(hasPendingSync(queues, { pendingQueueKinds: ['scan'] })).toBe(true)
  })

  it('does not confuse a kind with a type or the reverse', () => {
    expect(hasPendingSync({ queue: [], moduleQueue: [{ type: 'scan' }] }, { pendingQueueKinds: ['scan'] })).toBe(false)
    expect(hasPendingSync({ queue: [{ kind: 'inventario_session' }], moduleQueue: [] }, { pendingQueueTypes: ['inventario_session'] })).toBe(false)
  })

  it('ignores other modules, empty queues and definitions without queue types', () => {
    expect(hasPendingSync({ queue: [], moduleQueue: [queues.moduleQueue[0]] }, { pendingQueueTypes: ['inventario_session'] })).toBe(false)
    expect(hasPendingSync({ queue: [], moduleQueue: [] }, { pendingQueueTypes: ['inventario_session'] })).toBe(false)
    expect(hasPendingSync(queues, {})).toBe(false)
    expect(hasPendingSync(queues, undefined)).toBe(false)
    expect(hasPendingSync({}, { pendingQueueTypes: ['x'], pendingQueueKinds: ['y'] })).toBe(false)
  })
})

describe('hasPendingSync ownership', () => {
  const me = { tenantId: 'acme', userId: 1 }
  const other = { tenantId: 'acme', userId: 2 }
  const def = { pendingQueueTypes: ['inventario_session'], pendingQueueKinds: ['scan'] }

  it('ignores items owned by another user on the device (both queue shapes)', () => {
    expect(hasPendingSync({ queue: [{ kind: 'scan', owner: other }], moduleQueue: [] }, def, me)).toBe(false)
    expect(hasPendingSync({ queue: [], moduleQueue: [{ type: 'inventario_session', owner: other }] }, def, me)).toBe(false)
  })

  it('counts my own items and unowned legacy items', () => {
    expect(hasPendingSync({ queue: [{ kind: 'scan', owner: me }], moduleQueue: [] }, def, me)).toBe(true)
    expect(hasPendingSync({ queue: [], moduleQueue: [{ type: 'inventario_session' }] }, def, me)).toBe(true)
  })

  it('still blocks when mine sits next to someone else items', () => {
    const queues = { queue: [{ kind: 'scan', owner: other }, { kind: 'scan', owner: me }], moduleQueue: [] }
    expect(hasPendingSync(queues, def, me)).toBe(true)
  })

  it('counts everything when the current owner is unknown', () => {
    expect(hasPendingSync({ queue: [{ kind: 'scan', owner: other }], moduleQueue: [] }, def, null)).toBe(true)
  })
})

describe('GROUP_REJECTED and the records screen name', () => {
  it('is a group error code with es and zh text', () => {
    expect(GROUP_ERROR_CODES).toContain('GROUP_REJECTED')
    expect(es['import.error.GROUP_REJECTED']).toBeTruthy()
    expect(zh['import.error.GROUP_REJECTED']).toBeTruthy()
  })

  it('fills the screen name into the retry warning, Registros by default', () => {
    const tes = (key) => es[key] || key
    const tzh = (key) => zh[key] || key
    expect(checkBeforeRetryText(tes, {})).toMatch(/en Registros \(/)
    expect(checkBeforeRetryText(tes, { recordsScreenKey: 'import.screen.tarimas' })).toMatch(/en Tarimas \(/)
    expect(checkBeforeRetryText(tzh, { recordsScreenKey: 'import.screen.tarimas' })).toContain('托盘')
    expect(checkBeforeRetryText(tzh, {})).toContain('记录')
    expect(checkBeforeRetryText(tes, {})).not.toMatch(/\{screen\}/)
    expect(checkBeforeRetryText(tzh, {})).not.toMatch(/\{screen\}/)
  })
})
