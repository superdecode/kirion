import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { kvSet, kvGet } from '../offline/kvStore'
import { pruneOrderSnapshots, isPrunableOrderKey } from './pruneOrderSnapshots'

const H = 60 * 60 * 1000

describe('isPrunableOrderKey', () => {
  it('matches only per-order keys and never temp folios', () => {
    expect(isPrunableOrderKey('snap:recepcion:lines:7')).toBe(true)
    expect(isPrunableOrderKey('snap:despacho:folio-scans:9')).toBe(true)
    expect(isPrunableOrderKey('snap:despacho:folio:offline-f-1')).toBe(false)
    expect(isPrunableOrderKey('snap:recepcion:novedad-tipos')).toBe(false)
    expect(isPrunableOrderKey('snap:despacho:folios')).toBe(false)
  })
})

function fakeKv(entries) {
  const store = new Map(Object.entries(entries))
  const gets = []
  return {
    store,
    gets,
    kvKeys: async (prefix) => [...store.keys()].filter((k) => k.startsWith(prefix)),
    kvGet: async (k) => { gets.push(k); return store.get(k) },
    kvDel: async (k) => { store.delete(k) },
    kvSet: async (k, v) => { store.set(k, v) },
  }
}

describe('pruneOrderSnapshots throttling', () => {
  const now = 1_000_000_000_000
  const old = { fetchedAt: now - 100 * H }

  it('runs at most once per 24h using the prune-last-run marker', async () => {
    const kv = fakeKv({ 'snap:recepcion:lines:1': old })
    expect(await pruneOrderSnapshots(now, kv)).toBe(1)
    expect(kv.store.get('prune-last-run')).toBe(now)
    kv.store.set('snap:recepcion:lines:2', old)
    kv.gets.length = 0
    expect(await pruneOrderSnapshots(now + 23 * H, kv)).toBe(0)
    expect(kv.gets).toEqual(['prune-last-run'])
    expect(kv.store.has('snap:recepcion:lines:2')).toBe(true)
    expect(await pruneOrderSnapshots(now + 25 * H, kv)).toBe(1)
  })

  it('reads only matching snapshot keys, never unrelated ones', async () => {
    const kv = fakeKv({
      'snap:recepcion:lines:1': { fetchedAt: now },
      'snap:despacho:folios': { fetchedAt: now },
      'snap:wmshub-outbound-rows': { rows: [] },
      'other:key': 1,
    })
    await pruneOrderSnapshots(now, kv)
    expect(kv.gets.filter((k) => k !== 'prune-last-run')).toEqual(['snap:recepcion:lines:1'])
  })
})

describe('pruneOrderSnapshots', () => {
  it('removes order snapshots older than 48h and keeps the rest', async () => {
    const now = 1_000_000_000_000
    await kvSet('snap:recepcion:lines:1', { data: 1, fetchedAt: now - 49 * H })
    await kvSet('snap:recepcion:events:2', { data: 1, fetchedAt: now - 47 * H })
    await kvSet('snap:despacho:folio:3', { data: 1, fetchedAt: now - 100 * H })
    await kvSet('snap:despacho:folio:offline-f-5', { data: 1, fetchedAt: now - 100 * H })
    await kvSet('snap:despacho:folios', { data: 1, fetchedAt: now - 100 * H })
    const removed = await pruneOrderSnapshots(now)
    expect(removed).toBe(2)
    expect(await kvGet('snap:recepcion:lines:1')).toBeUndefined()
    expect(await kvGet('snap:despacho:folio:3')).toBeUndefined()
    expect(await kvGet('snap:recepcion:events:2')).toBeDefined()
    expect(await kvGet('snap:despacho:folio:offline-f-5')).toBeDefined()
    expect(await kvGet('snap:despacho:folios')).toBeDefined()
  })
})
