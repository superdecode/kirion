import { describe, it, expect } from 'vitest'
import { buildDepuradoraRows, depuradoraHeaders } from './depuradoraExport'

const t = (k) => k
describe('depuradora export', () => {
  const data = {
    toSave: [{ obc: 'A', boxes: 3 }],
    conflicts: [{ outbound_order_no: 'B', operator: 'ANA', total_scanned: 5, total_expected: 5, draftBoxes: 2 }, { outbound_order_no: 'C', total_scanned: 1, total_expected: 2, draftBoxes: 0 }],
    decisions: { B: 'eliminar', C: 'dejar' },
  }
  it('lists orders to save first and then the already validated with their decision', () => {
    const rows = buildDepuradoraRows(data, t)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toEqual(['A', 'surtido.lote.depura.porGuardar', 'surtido.lote.depura.xl.guardar', '', '', 3])
    expect(rows[1]).toEqual(['B', 'surtido.lote.depura.yaValidadas', 'surtido.lote.depura.eliminar', 'ANA', '5/5', 2])
    expect(rows[2][2]).toBe('surtido.lote.depura.dejar')
    expect(rows[2][3]).toBe('')
  })
  it('has one header per column', () => {
    expect(depuradoraHeaders(t)).toHaveLength(buildDepuradoraRows(data, t)[0].length)
  })
})
