import { describe, it, expect, vi, afterEach } from 'vitest'
import { parseLocalDateTime } from '../shared/import/importCore.js'

afterEach(() => vi.restoreAllMocks())

describe('parseLocalDateTime formatter cache', () => {
  it('builds one wall clock formatter per timezone', () => {
    const Original = Intl.DateTimeFormat
    const built = []
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function spy(locale, options) {
      // Solo el formateador del importador pide hourCycle junto con minutos y sin segundos.
      if (options?.hourCycle === 'h23' && !options.second) built.push(options.timeZone)
      return new Original(locale, options)
    })
    for (const minute of ['01', '02', '03']) {
      parseLocalDateTime(`2026-04-05 10:${minute}`, 'Europe/Madrid')
      parseLocalDateTime(`2026-04-05 10:${minute}`, 'Asia/Tokyo')
    }
    expect(built).toEqual(['Europe/Madrid', 'Asia/Tokyo'])
  })
})
