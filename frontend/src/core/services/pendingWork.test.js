import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.hoisted(() => {
  const mem = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)) },
      removeItem: (k) => { mem.delete(k) },
    },
  })
})
import { useOfflineStore } from '../stores/offlineStore'
import { useSurtidoStore } from '../../modules/Surtido/stores/surtidoStore'
import { collectPendingWork, countPendingWork, buildPendingCsv, pendingExportFileName } from './pendingWork'

const me = { tenantId: 't1', userId: 7 }
const other = { tenantId: 't1', userId: 8 }

beforeEach(() => {
  useOfflineStore.setState({ queue: [], moduleQueue: [] })
  useSurtidoStore.setState({ pendingSync: [] })
})

describe('pending work', () => {
  it('counts only items the current user may replay, across all three queues', () => {
    useOfflineStore.setState({
      queue: [{ id: 1, owner: me }, { id: 2, owner: other }],
      moduleQueue: [{ id: 3, type: 'recepcion_scan', owner: me }, { id: 4 }],
    })
    useSurtidoStore.setState({ pendingSync: [{ key: 'k1', owner: me }] })

    expect(countPendingWork(me)).toBe(4)
    const bySection = Object.fromEntries(collectPendingWork(me).map((s) => [s.modulo, s.items.length]))
    expect(bySection).toEqual({ DropScan: 1, Modulos: 2, Surtido: 1 })
  })

  it('is zero when nothing is pending', () => {
    expect(countPendingWork(me)).toBe(0)
  })
})

describe('buildPendingCsv', () => {
  it('writes a header, one row per item and the full item as JSON', () => {
    const csv = buildPendingCsv([
      { modulo: 'Modulos', items: [{ type: 'recepcion_scan', timestamp: '2026-12-10T10:00:00Z', payload: { code: 'A,"B"' } }] },
      { modulo: 'Surtido', items: [] },
    ])
    const lines = csv.replace('﻿', '').trim().split('\r\n')
    expect(lines[0]).toBe('modulo,tipo,fecha,datos')
    expect(lines).toHaveLength(2)
    expect(lines[1].startsWith('Modulos,recepcion_scan,2026-12-10T10:00:00Z,"')).toBe(true)
    // quotes and commas inside the JSON survive CSV escaping
    expect(lines[1]).toContain('""code"":""A,\\""B\\""""')
  })

  it('starts with a BOM so Excel reads accents', () => {
    expect(buildPendingCsv([]).charCodeAt(0)).toBe(0xFEFF)
  })

  it('names the file with the date and time', () => {
    expect(pendingExportFileName(new Date('2026-12-10T15:07:09Z'))).toBe('kirion-pendientes-2026-12-10-15-07-09.csv')
  })
})
