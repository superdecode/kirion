import { describe, it, expect } from 'vitest'
import { parseOrderList } from './orderList'
import {
  buildRows, countTabs, matchesTab, isWaitingSurtido, workloadByOperator, buildOrderIndex, resolveCodes, orderPayload, requiresLabeling,
} from './etiquetado'

const needs = { logisticsTrackNo: 'NEW-100', thirdOrderNo: 'OLD-100' }
const same = { logisticsTrackNo: 'SAME-1', thirdOrderNo: 'SAME-1' }
const rec = (n, meta = needs, extra = {}) => ({ outboundOrderNo: n, ...meta, ...extra })

describe('parseOrderList', () => {
  it('splits on newlines, commas, tabs and spaces and removes duplicates', () => {
    expect(parseOrderList('A1\nA2, A3\tA4  a1;A5')).toEqual(['A1', 'A2', 'A3', 'A4', 'A5'])
  })
})

describe('requiresLabeling', () => {
  it('uses the Despacho rule until the order has a record, then the stored value', () => {
    expect(requiresLabeling(rec('A', needs))).toBe(true)
    expect(requiresLabeling(rec('A', same))).toBe(false)
    expect(requiresLabeling(rec('A', same), { requiere_etiquetado: true })).toBe(true)
  })
})

describe('rows and tabs', () => {
  const records = [rec('P1'), rec('P2'), rec('AS'), rec('CO'), rec('NA', same), rec('CAN'), rec('DES')]
  const vaMap = {
    AS: { status: 'assigned', members: [{ id: 1, nombre: 'ANA' }], assigned_at: '2026-12-14T10:00:00Z' },
    CO: { status: 'completed', members: [{ id: 1, nombre: 'ANA' }, { id: 2, nombre: 'LUIS' }], completed_at: '2026-12-14T12:00:00Z', team_nombre: 'EQ' },
  }
  const trackingMap = { P1: { status: 'complete' }, CAN: { status: 'cancelled' } }
  const dispatchMap = { DES: 'despachada' }
  const rows = buildRows(records, { trackingMap, vaMap, dispatchMap })
  const byObc = Object.fromEntries(rows.map((r) => [r.obc, r]))

  it('classifies each order', () => {
    expect(byObc.P1.vaState).toBe('pending')
    expect(byObc.AS.vaState).toBe('assigned')
    expect(byObc.CO.vaState).toBe('completed')
    expect(byObc.NA.vaState).toBe('no_aplica')
    expect(byObc.P2.hasRecord).toBe(false)
  })
  it('counts the tabs: pending excludes cancelled and not-applicable orders; dispatched orders still count', () => {
    expect(countTabs(rows)).toEqual({ pendientes: 3, asignadas: 1, anomalias: 0, completadas: 1, todas: 7 })
    expect(matchesTab(byObc.CAN, 'pendientes')).toBe(false)
    expect(matchesTab(byObc.DES, 'pendientes')).toBe(true)
    expect(matchesTab(byObc.NA, 'pendientes')).toBe(false)
  })
  it('flags orders that are not finished in Surtido', () => {
    expect(isWaitingSurtido(byObc.P2)).toBe(true)
    expect(isWaitingSurtido(byObc.P1)).toBe(false)
    expect(isWaitingSurtido(byObc.NA)).toBe(false)
  })
  it('does not invent operator or dates without a record', () => {
    expect(byObc.P2.operatorLabel).toBe('')
    expect(byObc.P2.assignedAt).toBeNull()
    expect(byObc.CO.operatorLabel).toBe('ANA, LUIS')
  })
  it('counts each operator workload including team orders', () => {
    const load = workloadByOperator(rows)
    expect(load.find((w) => w.nombre === 'ANA')).toMatchObject({ asignadas: 1, completadas: 1, obcs: ['AS'] })
    expect(load.find((w) => w.nombre === 'LUIS')).toMatchObject({ asignadas: 0, completadas: 1 })
  })
})

describe('completed order with an open anomaly', () => {
  const va = { requiere_etiquetado: true, status: 'completed', members: [{ id: 1, nombre: 'ANA' }], anomalia_at: '2026-12-14T11:00:00Z', anomalia_motivo: 'otro', anomalia_nota: 'Falta caja' }
  const [row] = buildRows([rec('AN')], { vaMap: { AN: va } })
  it('counts as completed and stays in the anomalies tab until it is resolved', () => {
    expect(row.vaState).toBe('completed')
    expect(row.anomaly).toMatchObject({ motivo: 'otro', nota: 'Falta caja' })
    expect(countTabs([row])).toEqual({ pendientes: 0, asignadas: 0, anomalias: 1, completadas: 1, todas: 1 })
  })
  it('Rastreo sees both the completion and the anomaly, and Despacho does not warn', () => {
    expect(etiquetadoSummary(va, null)).toMatchObject({ state: 'completed', anomaly: 'otro' })
    expect(despachoLabelWarning(va, null)).toBeNull()
  })
})

describe('resolving scanned codes', () => {
  const index = buildOrderIndex([rec('OBC-1', needs, { thirdOrderNo: 'TP-9' }), rec('OBC-2', needs, { thirdOrderNo: 'DUP' }), rec('OBC-3', needs, { thirdOrderNo: 'DUP' })])
  it('matches the order number ignoring case and separators, and unique third-party references', () => {
    const [a, b, c, d] = resolveCodes(['obc-1', 'TP-9', 'DUP', 'NOPE'], index)
    expect(a.record.outboundOrderNo).toBe('OBC-1')
    expect(b.record.outboundOrderNo).toBe('OBC-1')
    expect(c.record).toBeNull() // ambigua: no se adivina
    expect(d.record).toBeNull()
  })
})

describe('order payload', () => {
  it('never estimates pieces and only sends boxes that exist', () => {
    expect(orderPayload(rec('A', needs, { outboundBoxCount: 4 }))).toEqual({ obc: 'A', requiere_etiquetado: true, cajas: 4, piezas: null, auto_cajas: true, auto_sku: false, auto_sku_codigo: null })
    expect(orderPayload(rec('B', same)).cajas).toBeNull()
  })
})

import { etiquetadoSummary, despachoLabelWarning } from './etiquetado'

describe('etiquetadoSummary (Rastreo y Despacho)', () => {
  it('shows "No aplica" when the order does not require labeling, never "Pendiente"', () => {
    expect(etiquetadoSummary(null, rec('A', same)).state).toBe('no_aplica')
    expect(etiquetadoSummary({ requiere_etiquetado: false, status: 'pending' }, null).state).toBe('no_aplica')
  })
  it('shows "Sin registro" for old orders without a record and does not invent data', () => {
    const s = etiquetadoSummary(null, rec('A', needs))
    expect(s).toMatchObject({ state: 'sin_registro', operador: '', assignedAt: null, completedAt: null })
    expect(etiquetadoSummary(null, null).state).toBe('sin_registro')
  })
  it('reports who labeled and who registered, separately, and the whole team', () => {
    const s = etiquetadoSummary({
      requiere_etiquetado: true, status: 'completed', team_nombre: 'EQ',
      members: [{ id: 1, nombre: 'ANA' }, { id: 2, nombre: 'LUIS' }], completed_by_nombre: 'SUPERVISOR', completed_at: '2026-12-14T12:00:00Z',
    }, null)
    expect(s).toMatchObject({ state: 'completed', operador: 'ANA, LUIS', team: 'EQ', completedBy: 'SUPERVISOR' })
  })
  it('warns in Despacho only when labeling is required and not completed, and never blocks', () => {
    expect(despachoLabelWarning({ requiere_etiquetado: true, status: 'assigned', members: [] }, null)).toBe('pending')
    expect(despachoLabelWarning(null, rec('A', needs))).toBe('pending')
    expect(despachoLabelWarning({ requiere_etiquetado: true, status: 'completed', members: [] }, null)).toBeNull()
    expect(despachoLabelWarning(null, rec('A', same))).toBeNull()
  })
})

import { etiquetadoRowsForSearch } from './etiquetado'

describe('Rastreo search by box', () => {
  it('resolves box -> order -> labeling and shows "No aplica" / "Sin registro" correctly', () => {
    const results = {
      surtido_validacion: [{ scanned_code: 'BOX-1', outbound_order_no: 'O1' }],
      despacho: [{ codigo_caja: 'BOX-1', outbound_order_no: 'O2' }],
      despacho_ordenes: [{ outbound_order_no: 'O3' }],
      etiquetado: [{ outbound_order_no: 'O1', requiere_etiquetado: true, status: 'completed', members: [{ id: 1, nombre: 'ANA' }], completed_by_nombre: 'SUP' }],
    }
    const sheet = [rec('O2', same), rec('O3', needs)]
    const rows = etiquetadoRowsForSearch(results, sheet)
    expect(rows.map((r) => [r.obc, r.summary.state])).toEqual([['O1', 'completed'], ['O2', 'no_aplica'], ['O3', 'sin_registro']])
    expect(rows[0].summary).toMatchObject({ operador: 'ANA', completedBy: 'SUP' })
  })
})
