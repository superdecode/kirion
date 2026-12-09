import { describe, it, expect, vi } from 'vitest'

vi.mock('pg', () => {
  class Pool { on() {} connect() {} query() {} end() {} }
  return { default: { Pool, types: { setTypeParser() {} } }, Pool, types: { setTypeParser() {} } }
})

const { serializeClientQueries } = await import('../config/database.js')

function makeClient() {
  let active = 0
  let maxActive = 0
  const order = []
  return {
    release: vi.fn(),
    get maxActive() { return maxActive },
    order,
    async query(text) {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 5))
      active -= 1
      order.push(text)
      if (text === 'boom') throw new Error('boom')
      return { rows: [text] }
    },
  }
}

describe('serializeClientQueries', () => {
  it('never runs two queries at once under Promise.all and keeps result order', async () => {
    const client = makeClient()
    const view = serializeClientQueries(client)
    const [a, b, c] = await Promise.all([view.query('a'), view.query('b'), view.query('c')])
    expect(client.maxActive).toBe(1)
    expect(client.order).toEqual(['a', 'b', 'c'])
    expect([a.rows[0], b.rows[0], c.rows[0]]).toEqual(['a', 'b', 'c'])
  })

  it('a failed query rejects its own caller and does not block later ones', async () => {
    const client = makeClient()
    const view = serializeClientQueries(client)
    const results = await Promise.allSettled([view.query('boom'), view.query('next')])
    expect(results[0].status).toBe('rejected')
    expect(results[1].status).toBe('fulfilled')
  })

  it('passes other members through to the real client', () => {
    const client = makeClient()
    serializeClientQueries(client).release()
    expect(client.release).toHaveBeenCalledOnce()
  })
})
