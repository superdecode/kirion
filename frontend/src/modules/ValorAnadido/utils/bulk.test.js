import { describe, it, expect } from 'vitest'
import { runEach } from './bulk'

describe('runEach', () => {
  it('keeps going when one order fails', async () => {
    const results = await runEach([{ obc: 'A' }, { obc: 'B' }, { obc: 'C' }], async (row) => {
      if (row.obc === 'B') throw new Error('x')
      return { data: { obc: row.obc, ok: true } }
    })
    expect(results.map((r) => [r.obc, r.ok])).toEqual([['A', true], ['B', false], ['C', true]])
  })
})
