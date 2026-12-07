import { describe, it, expect } from 'vitest'
import { filterCsvStreamByCode, normalizeLookupCode, parseLookupCodes } from '../modules/wms/utils/sheetOrderFilter.js'

const HEADER = 'Outbound_出库单号,Reference,Box'
const enc = new TextEncoder()

async function* chunks(text, size) {
  const bytes = enc.encode(text)
  for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size)
}

describe('normalizeLookupCode', () => {
  it('uppercases and strips unsafe chars', () => {
    expect(normalizeLookupCode(' obc06-22 612020se\n')).toBe('OBC06-22612020SE')
  })
  it('returns empty for junk', () => {
    expect(normalizeLookupCode('  ')).toBe('')
    expect(normalizeLookupCode(null)).toBe('')
  })
})

describe('filterCsvStreamByCode', () => {
  const body = [
    HEADER,
    'OBC111,ref1,A',
    'OBC222,ref2,B',
    'OBC222,ref2,C',
    'OBC333,xOBC222y,D',
    'OBC444,ref4,E',
  ].join('\n') + '\n'

  it('keeps header plus every row containing the code, across chunk boundaries', async () => {
    for (const size of [1, 7, 16, 1000]) {
      const out = await filterCsvStreamByCode(chunks(body, size), 'OBC222')
      expect(out.split('\n')).toEqual([HEADER, 'OBC222,ref2,B', 'OBC222,ref2,C', 'OBC333,xOBC222y,D', ''])
    }
  })

  it('is case-insensitive and handles CRLF and a last line without newline', async () => {
    const crlf = 'H1,H2\r\nobc9,x\r\nOTHER,y'
    const out = await filterCsvStreamByCode(chunks(crlf, 5), 'OBC9')
    expect(out).toBe('H1,H2\nobc9,x\n')
    const tail = await filterCsvStreamByCode(chunks('H\nOBC5,z', 3), 'OBC5')
    expect(tail).toBe('H\nOBC5,z\n')
  })

  it('does not split multibyte characters across chunks', async () => {
    const text = `${HEADER}\nOBC7,原箱唛号换新,F\n`
    const out = await filterCsvStreamByCode(chunks(text, 2), 'OBC7')
    expect(out).toContain('原箱唛号换新')
  })

  it('returns only the header when nothing matches', async () => {
    const out = await filterCsvStreamByCode(chunks(body, 10), 'NOPE')
    expect(out).toBe(`${HEADER}\n`)
  })

  it('keeps rows matching any of several codes in a single pass', async () => {
    const out = await filterCsvStreamByCode(chunks(body, 9), ['OBC111', 'OBC444'])
    expect(out.split('\n')).toEqual([HEADER, 'OBC111,ref1,A', 'OBC444,ref4,E', ''])
  })

  it('rejects an empty code list', async () => {
    await expect(filterCsvStreamByCode(chunks(body, 10), [])).rejects.toThrow()
    await expect(filterCsvStreamByCode(chunks(body, 10), ['', null])).rejects.toThrow()
  })

  it('rejects an empty code', async () => {
    await expect(filterCsvStreamByCode(chunks(body, 10), '')).rejects.toThrow()
  })
})

describe('parseLookupCodes', () => {
  it('splits, normalizes, dedupes and drops short or junk codes', () => {
    expect(parseLookupCodes('obc-1234, OBC-1234 ,ab,,OBC 9999')).toEqual(['OBC-1234', 'OBC9999'])
  })
  it('caps the batch size', () => {
    const many = Array.from({ length: 80 }, (_, i) => `OBC${String(i).padStart(5, '0')}`).join(',')
    expect(parseLookupCodes(many)).toHaveLength(50)
  })
  it('is empty for missing input', () => {
    expect(parseLookupCodes(undefined)).toEqual([])
  })
})
