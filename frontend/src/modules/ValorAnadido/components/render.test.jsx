import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.hoisted(() => {
  const data = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, String(v)) }, removeItem: (k) => { data.delete(k) },
  })
  vi.stubGlobal('navigator', { onLine: true })
})

vi.mock('../services/valorAnadidoService', () => ({
  saveLabelConfig: vi.fn(), markAnomaly: vi.fn(), resolveAnomaly: vi.fn(), addOrderNote: vi.fn(), getOrderEvents: vi.fn(), createOperator: vi.fn(), updateOperator: vi.fn(), deactivateOperator: vi.fn(),
  createTeam: vi.fn(), updateTeam: vi.fn(), deactivateTeam: vi.fn(),
}))
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import OperatorsView from './OperatorsView'
import OrdersTable from './OrdersTable'
import AssigneePicker from './AssigneePicker'
import EtiquetadoInfo from './EtiquetadoInfo'
import EtiquetadoChip from './EtiquetadoChip'
import { DecisionForm } from './CompletionDecision'
import { initialAnswer } from '../utils/completionDecision'
import { buildRows } from '../utils/etiquetado'

const needs = { logisticsTrackNo: 'NEW', thirdOrderNo: 'OLD' }
const records = ['P', 'S', 'A', 'C', 'N'].map((n) => ({ outboundOrderNo: `OBC-${n}`, receiverName: 'Tienda', ...(n === 'N' ? { logisticsTrackNo: 'X', thirdOrderNo: 'X' } : needs) }))
const rows = buildRows(records, {
  vaMap: {
    'OBC-A': { status: 'assigned', members: [{ id: 1, nombre: 'ANA' }], assigned_at: '2026-12-14T10:00:00Z' },
    'OBC-C': { status: 'completed', members: [{ id: 1, nombre: 'ANA' }, { id: 2, nombre: 'LUIS' }], team_nombre: 'EQ', completed_at: '2026-12-14T12:00:00Z' },
  },
  trackingMap: { 'OBC-P': { status: 'complete' } },
  dispatchMap: { 'OBC-C': 'en_folio' },
})

describe('Valor Anadido components render', () => {
  it('renders the orders table with every state, the waiting-surtido badge and "Sin registro"', () => {
    const html = renderToStaticMarkup(
      <OrdersTable rows={rows} total={rows.length} page={1} pageSize={50} selected={new Set(['OBC-A'])} onToggle={() => {}} onToggleAll={() => {}}
        can={{ assign: true, reopen: true }} onHistory={() => {}} onReopen={() => {}} onMembers={() => {}} />,
    )
    for (const obc of ['OBC-P', 'OBC-S', 'OBC-A', 'OBC-C', 'OBC-N']) expect(html).toContain(obc)
    expect(html).toContain('Aún en surtido')
    expect(html).toContain('Sin registro')
    expect(html).toContain('ANA, LUIS')
    expect(html).toContain('No aplica')
  })
  it('shows both states when a completed order still has an open anomaly', () => {
    const va = { requiere_etiquetado: true, status: 'completed', members: [], anomalia_at: '2026-12-14T11:00:00Z', anomalia_motivo: 'otro', anomalia_nota: 'Falta caja' }
    const open = buildRows([records[0]], { vaMap: { 'OBC-P': va } })
    const html = renderToStaticMarkup(<OrdersTable rows={open} total={1} page={1} pageSize={50} selected={new Set()} onToggle={() => {}} onToggleAll={() => {}} can={{}} />)
    const info = renderToStaticMarkup(<EtiquetadoInfo etiquetado={va} record={null} />)
    for (const out of [html, info]) {
      expect(out).toContain('Anormalidad')
      expect(out).toMatch(/>Completad[ao]</)
    }
  })
  it('asks about missing boxes, and only about processing when the order is cancelled', () => {
    const ask = (question) => renderToStaticMarkup(<DecisionForm question={question} answer={initialAnswer(question)} onChange={() => {}} />)
    const boxes = ask({ cancelled: false, cajas_faltantes: ['BX1', 'BX2'], falta_material: true, cajas: 10, sku_etiquetas: null })
    for (const code of ['BX1', 'BX2']) expect(boxes).toContain(`>${code}<`)
    expect(boxes).toContain('value="2"')
    expect(boxes).not.toContain('No se procesó')
    const cancelled = ask({ cancelled: true, cajas_faltantes: ['BX1'], falta_material: true, cajas: 10, sku_etiquetas: null })
    expect(cancelled).toContain('No se procesó')
    expect(cancelled).not.toContain('BX1')
  })
  it('shows the discounted boxes of a partial order', () => {
    const part = buildRows([records[0]], { vaMap: { 'OBC-P': { requiere_etiquetado: true, status: 'completed', members: [], completado_tipo: 'parcial', cajas_descontadas: 2 } } })
    expect(renderToStaticMarkup(<OrdersTable rows={part} total={1} page={1} pageSize={50} selected={new Set()} onToggle={() => {}} onToggleAll={() => {}} can={{}} />)).toContain('Parcial (-2 cajas)')
  })
  it('renders the empty table and the picker', () => {
    expect(renderToStaticMarkup(<OrdersTable rows={[]} total={0} page={1} pageSize={50} selected={new Set()} onToggle={() => {}} onToggleAll={() => {}} can={{}} />)).toContain('No hay órdenes')
    const picker = renderToStaticMarkup(
      <AssigneePicker operators={[{ id: 1, nombre: 'ANA' }, { id: 2, nombre: 'LUIS' }]} teams={[{ id: 't', nombre: 'EQ', members: [{ id: 1, nombre: 'ANA' }] }]}
        value={{ operatorIds: [1, 2], teamId: null }} onChange={() => {}} />,
    )
    expect(picker).toContain('se reparte entre 2 operadores')
    expect(picker).toContain('aria-pressed="true"')
  })
  it('renders the Rastreo stage and the Despacho chip', () => {
    const info = renderToStaticMarkup(<EtiquetadoInfo etiquetado={null} record={records[4]} showBoxNote />)
    expect(info).toContain('No aplica')
    expect(info).toContain('por orden')
    const sin = renderToStaticMarkup(<EtiquetadoInfo etiquetado={null} record={records[0]} />)
    expect(sin).toContain('Sin registro')
    expect(renderToStaticMarkup(<EtiquetadoChip va={null} meta={records[0]} />)).toContain('Falta etiquetar')
    expect(renderToStaticMarkup(<EtiquetadoChip va={{ requiere_etiquetado: true, status: 'completed', members: [] }} meta={null} />)).toContain('Etiquetado VA')
    expect(renderToStaticMarkup(<EtiquetadoChip va={null} meta={records[4]} />)).toBe('')
  })
  it('renders operators first, with their saved team and no running counters', () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <OperatorsView operators={[{ id: 1, nombre: 'ANA' }]} teams={[{ id: 't', nombre: 'TURNO A', members: [{ id: 1, nombre: 'ANA' }] }]} can={{ operatorsCreate: true, operatorsUpdate: true, operatorsDelete: false, teamsCreate: true, teamsEdit: true }} />
      </QueryClientProvider>,
    )
    expect(html).not.toContain('completadas')
    expect(html).toContain('TURNO A')
    expect(html).toContain('Crear Nuevo')
    expect(html).not.toContain('Dar de baja')
  })
})
