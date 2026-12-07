import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.hoisted(() => {
  const data = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, String(v)) }, removeItem: (k) => { data.delete(k) },
  })
  vi.stubGlobal('navigator', { onLine: true })
})
vi.mock('../../../modules/Surtido/services/surtidoService', () => ({
  createScanSession: vi.fn(), updateScanSession: vi.fn(), addScanEvent: vi.fn(), addManualScanEvent: vi.fn(), upsertOrderTracking: vi.fn(),
}))

import SurtidoConflictNotice from './SurtidoConflictNotice'
import { useSurtidoStore } from '../../../modules/Surtido/stores/surtidoStore'
import { useI18nStore } from '../../stores/i18nStore'

describe('SurtidoConflictNotice', () => {
  beforeEach(() => { useSurtidoStore.setState({ pendingSync: [] }) })

  it('renders nothing without blocked sessions', () => {
    expect(renderToStaticMarkup(<SurtidoConflictNotice />)).toBe('')
  })

  it('names the order, the operator and the scan count, with retry and discard actions', () => {
    useSurtidoStore.setState({
      pendingSync: [
        { key: 'c', kind: 'create_session', tempSessionId: 'offline-9', payload: { body: { outbound_order_no: 'OBC-77' } }, blocked: { operator: 'Evelyn' } },
        { key: 's1', payload: { session_id: 'offline-9', scanned_code: 'A' } },
        { key: 's2', payload: { session_id: 'offline-9', scanned_code: 'B' } },
      ],
    })
    const { t } = useI18nStore.getState()
    const html = renderToStaticMarkup(<SurtidoConflictNotice />)
    expect(html).toContain('OBC-77')
    expect(html).toContain('Evelyn')
    expect(html).toContain('2 registro')
    expect(html).toContain(t('surtido.conflict.retry'))
    expect(html).toContain(t('surtido.conflict.discard'))
    expect(html).toContain('role="alert"')
  })
})
