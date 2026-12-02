import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('../../WmsHub/services/googleSheetsService', () => ({ getInventoryList: vi.fn() }))

import api from '../../../core/services/api'
import { getInventoryList } from '../../WmsHub/services/googleSheetsService'
import es from '../../../core/stores/locales/es.js'
import zh from '../../../core/stores/locales/zh.js'
import { rejectedRowsForDownload, hasPendingSync } from '../../../core/import/importFlow'
import { inventoryImportDefinition as definition } from './inventoryImportDefinition'

const stockResponse = (records, extra = {}) => ({ success: true, data: { records, total: records.length, ...extra } })
const stock = stockResponse([
  {
    customizeBarcode: '62503559-3', customizeCode: 'SKU-OK', productName: 'Producto OK', cellNo: 'C-01',
    availableAmount: 4, lockAmount: 0,
  },
  { customizeBarcode: 'LOCKED-1', customizeCode: '', availableAmount: 0, lockAmount: 2 },
  { customizeBarcode: 'EMPTY-1', customizeCode: '', availableAmount: 0, lockAmount: 0 },
])
const row = (n, codigo, estado = '', codigo2 = '') => ({ row: n, codigo, codigo_2: codigo2, estado })
const unknown = { sku: '', product_name: '', cell_no: '', was_swapped: '' }
const okFields = { sku: 'SKU-OK', product_name: 'Producto OK', cell_no: 'C-01', was_swapped: '' }
const userColumns = (r) => ({ row: r.row, codigo: r.codigo, codigo_2: r.codigo_2, estado: r.estado })

beforeEach(() => {
  vi.resetAllMocks()
  getInventoryList.mockResolvedValue(stock)
})

describe('shape', () => {
  it('declares the spec columns with their required flags', () => {
    expect(definition.id).toBe('inventario')
    expect(definition.templateName).toMatch(/\.xlsx$/)
    expect(definition.columns.map((c) => `${c.key}${c.required ? '*' : ''}`)).toEqual([
      'referencia', 'fecha_hora*', 'operador*', 'tipo*', 'ubicacion_origen*',
      'codigo*', 'codigo_2', 'estado', 'ubicacion_destino', 'notas',
    ])
    expect(definition.columns[0].example).toBe('EJEMPLO')
  })

  it('has Spanish and Chinese text for every instruction key', () => {
    const keys = [
      ...definition.columns.map((c) => c.helpKey), ...definition.instructionKeys,
      ...['title', 'keepHeaders', 'requiredMark', 'exampleRow', 'textFormat', 'longNumbers', 'maxRows', 'mergedAndHidden',
        'column', 'required', 'example', 'description', 'yes', 'no'].map((k) => `import.template.${k}`),
    ]
    for (const key of keys) {
      expect(es[key], `es ${key}`).toBeTruthy()
      expect(zh[key], `zh ${key}`).toBeTruthy()
    }
  })
})

describe('instruction texts', () => {
  it('keeps the shared header rule free of module wording', () => {
    expect(es['import.template.keepHeaders']).toContain('una fila por registro capturado')
    expect(es['import.template.keepHeaders']).not.toContain('escaneo')
    expect(zh['import.template.keepHeaders']).not.toContain('扫描')
  })
})

describe('prepareRows', () => {
  it('fills the three states like the capture screen does', async () => {
    const rows = [row(2, '62503559-3'), row(3, 'LOCKED-1'), row(4, 'NOPE-9'), row(5, 'EMPTY-1')]
    const prepared = await definition.prepareRows(rows)
    expect(prepared.map((r) => r.estado)).toEqual(['ok', 'bloqueado', 'no_wms', 'bloqueado'])
    expect(rows.every((r) => r.estado === '')).toBe(true)
  })

  it('matches SKU, scanner formats and slash or dash variants', async () => {
    const rows = [row(2, 'sku-ok'), row(3, '62503559/3'), row(4, '62503559&3')]
    expect((await definition.prepareRows(rows)).map((r) => r.estado)).toEqual(['ok', 'ok', 'ok'])
  })

  it('swaps the codes like live capture when only codigo_2 is in stock', async () => {
    const rows = [row(2, 'NOPE-9', '', '62503559-3'), row(3, 'NOPE-8', '', 'LOCKED-1')]
    const prepared = await definition.prepareRows(rows)
    expect(prepared.map(userColumns)).toEqual([
      row(2, '62503559-3', 'ok', 'NOPE-9'), row(3, 'LOCKED-1', 'bloqueado', 'NOPE-8'),
    ])
    expect(prepared.map((r) => r.was_swapped)).toEqual(['1', '1'])
    expect(prepared[0]).not.toBe(rows[0])
    expect(rows[0]).toEqual(row(2, 'NOPE-9', '', '62503559-3'))
  })

  it('does not swap when codigo is found or neither code is', async () => {
    const rows = [row(2, 'LOCKED-1', '', '62503559-3'), row(3, 'NOPE-9', '', 'NOPE-8')]
    const prepared = await definition.prepareRows(rows)
    expect(prepared.map(userColumns)).toEqual([
      row(2, 'LOCKED-1', 'bloqueado', '62503559-3'), row(3, 'NOPE-9', 'no_wms', 'NOPE-8'),
    ])
    expect(prepared.map((r) => r.was_swapped)).toEqual(['', ''])
  })

  it('does not swap rows whose state is written in the file', async () => {
    const rows = [row(2, 'NOPE-9', 'no_wms', '62503559-3'), row(3, 'X-1')]
    expect((await definition.prepareRows(rows))[0]).toEqual({ ...rows[0], ...unknown })
  })

  it('loads fresh stock once and keeps the states written in the file', async () => {
    const prepared = await definition.prepareRows([row(2, 'NOPE-9', 'ok'), row(3, 'A-1'), row(4, 'B-2')])
    expect(prepared.map((r) => r.estado)).toEqual(['ok', 'no_wms', 'no_wms'])
    expect(getInventoryList).toHaveBeenCalledTimes(1)
    expect(getInventoryList).toHaveBeenCalledWith({ forceFresh: true })
  })

  it('looks up the stock item for rows with a written state, keeping the state', async () => {
    const [prepared] = await definition.prepareRows([row(2, '62503559-3', 'bloqueado')])
    expect(prepared).toEqual({ ...row(2, '62503559-3', 'bloqueado'), ...okFields })
    expect(getInventoryList).toHaveBeenCalledWith({ forceFresh: true })
  })

  it('does not load stock when no row has a code', async () => {
    await definition.prepareRows([row(2, '', 'no_wms')])
    expect(getInventoryList).not.toHaveBeenCalled()
  })

  it('sends rows without stock fields when every state is written and stock cannot load', async () => {
    getInventoryList.mockRejectedValue(new Error('Network Error'))
    const rows = [row(2, 'X-1', 'ok'), row(3, 'Y-1', 'no_wms')]
    const prepared = await definition.prepareRows(rows)
    expect(prepared).toEqual(rows)
    expect(prepared[0]).not.toHaveProperty('sku')
    expect(prepared[0]).not.toHaveProperty('cell_no')
  })

  it('also sends them plain when the stock is partial and every state is written', async () => {
    getInventoryList.mockResolvedValue(stockResponse(stock.data.records, { partial: true }))
    const rows = [row(2, '62503559-3', 'ok')]
    expect(await definition.prepareRows(rows)).toEqual(rows)
  })

  it('still fails closed when some state is empty and stock cannot load', async () => {
    getInventoryList.mockRejectedValue(new Error('Network Error'))
    await expect(definition.prepareRows([row(2, 'X-1', 'ok'), row(3, 'Y-1')]))
      .rejects.toMatchObject({ code: 'STOCK_UNAVAILABLE' })
  })

  it('cuts sku, product name and cell to the server limits', async () => {
    getInventoryList.mockResolvedValue(stockResponse([{
      customizeBarcode: 'BIG-1', customizeCode: 's'.repeat(300), productName: 'p'.repeat(900),
      cellNo: 'c'.repeat(200), availableAmount: 1,
    }]))
    const [prepared] = await definition.prepareRows([row(2, 'BIG-1')])
    expect(prepared.sku).toHaveLength(200)
    expect(prepared.product_name).toHaveLength(500)
    expect(prepared.cell_no).toHaveLength(100)
  })

  it('words the stock error so it does not offer filling estado as a fix when rows lack it', () => {
    expect(es['import.inventario.error.STOCK_UNAVAILABLE']).toMatch(/vac/i)
    expect(zh['import.inventario.error.STOCK_UNAVAILABLE']).toBeTruthy()
  })

  it('sends the capture fields as strings, empty when unknown or a dash', async () => {
    getInventoryList.mockResolvedValue(stockResponse([
      { customizeBarcode: 'NUM-1', customizeCode: '-', productName: 77, cellNo: '', availableAmount: 1 },
    ]))
    const rows = [row(2, 'NUM-1'), row(3, 'NOPE-9')]
    const prepared = await definition.prepareRows(rows)
    expect(prepared[0]).toMatchObject({ ...unknown, product_name: '77' })
    expect(prepared[1]).toMatchObject(unknown)
    expect(rows[0]).toEqual(row(2, 'NUM-1'))
  })

  it('takes the fields of a swapped item like resolveSwap does', async () => {
    getInventoryList.mockResolvedValue(stockResponse([{
      customizeBarcode: 'BOX-2', customizeCode: 'SKU-B', productName: 'Generico', cellNo: 'C-02',
      skuList: [{ skuCode: 'SKU-LIST', skuName: 'Nombre lista' }], availableAmount: 1,
    }]))
    const [prepared] = await definition.prepareRows([row(2, 'NOPE-9', '', 'BOX-2')])
    expect(prepared).toMatchObject({
      sku: 'SKU-LIST', product_name: 'Nombre lista', cell_no: 'C-02', was_swapped: '1',
    })
  })

  it.each(['#N/A', 'null', '-', '0'])('does not swap a placeholder %s out of codigo', async (codigo) => {
    const [prepared] = await definition.prepareRows([row(2, codigo, '', '62503559-3')])
    expect(prepared).toMatchObject({ codigo, codigo_2: '62503559-3', ...unknown })
  })

  it('leaves the state empty when there is no code to look up', async () => {
    expect((await definition.prepareRows([row(2, '')]))[0].estado).toBe('')
  })

  it('fails when stock cannot load, even with a saved offline copy', async () => {
    await definition.prepareRows([row(2, '62503559-3')])
    getInventoryList.mockRejectedValue(new Error('Network Error'))
    await expect(definition.prepareRows([row(2, '62503559-3')]))
      .rejects.toMatchObject({ code: 'STOCK_UNAVAILABLE' })
  })

  it.each([
    ['no records', stockResponse([])],
    ['no usable codes', stockResponse([{ customizeBarcode: '', customizeCode: '' }])],
    ['a partial sheet', stockResponse(stock.data.records, { partial: true })],
  ])('fails with %s instead of assuming no_wms', async (_name, response) => {
    getInventoryList.mockResolvedValue(response)
    await expect(definition.prepareRows([row(2, 'X-1')])).rejects.toMatchObject({ code: 'STOCK_UNAVAILABLE' })
  })
})

describe('preview and commit', () => {
  it.each(['preview', 'commit'])('%s posts the payload with a long timeout and returns data', async (step) => {
    api.post.mockResolvedValue({ data: { success: true, data: { step } } })
    const payload = { rows: [{ row: 2, codigo: 'X' }], file_name: 'a.csv' }
    await expect(definition[step](payload)).resolves.toEqual({ step })
    expect(api.post).toHaveBeenCalledWith(`/wmshub/inventory-import/${step}`, payload, { timeout: 120000 })
  })
})

describe('getRecordCode', () => {
  it('returns the generated tarima code of a created record', () => {
    expect(definition.getRecordCode({ tarima_code: 'SEC-20261201M01' })).toBe('SEC-20261201M01')
  })
})

describe('rejected rows download', () => {
  it('keeps only the file columns, without the client fields', async () => {
    const fileRows = [row(2, '62503559-3')]
    await definition.prepareRows(fileRows)
    const [record] = rejectedRowsForDownload(fileRows, [{ valid: false, rowNumbers: [2], errors: [] }], (k) => k)
    expect(Object.keys(record)).toEqual(['codigo', 'codigo_2', 'estado', 'import.download.reason'])
  })
})

describe('pending sync blocking', () => {
  it('still blocks on queued inventory captures and ignores DropScan ones', () => {
    expect(hasPendingSync({ queue: [], moduleQueue: [{ type: 'inventario_session' }] }, definition)).toBe(true)
    expect(hasPendingSync({ queue: [{ kind: 'scan' }], moduleQueue: [] }, definition)).toBe(false)
  })
})

describe('retry warning keeps the Registros wording', () => {
  it('names Registros', async () => {
    const { default: es } = await import('../../../core/stores/locales/es.js')
    const { checkBeforeRetryText } = await import('../../../core/import/importFlow')
    expect(checkBeforeRetryText((k) => es[k] || k, definition)).toMatch(/en Registros \(/)
  })
})
