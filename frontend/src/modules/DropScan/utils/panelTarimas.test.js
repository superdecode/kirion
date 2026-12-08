import { describe, expect, it } from 'vitest'
import { mergePanelTarimas } from './panelTarimas'

describe('mergePanelTarimas', () => {
  it('raises the server count with the local count of an open tab', () => {
    const out = mergePanelTarimas([{ id: 1, codigo: 'T1', cantidad_guias: 3 }], [{ tarima: { id: 1, cantidad_guias: 7 } }])
    expect(out[0].cantidad_guias).toBe(7)
  })

  it('never lowers the server count', () => {
    const out = mergePanelTarimas([{ id: 1, cantidad_guias: 9 }], [{ tarima: { id: 1, cantidad_guias: 4 } }])
    expect(out[0].cantidad_guias).toBe(9)
  })

  it('adds pallets that only exist locally (created offline), as in process', () => {
    const out = mergePanelTarimas([], [{ tarima: { id: 'offline-1', codigo: 'T-OFF', cantidad_guias: 2 } }])
    expect(out).toEqual([{ estado: 'EN_PROCESO', id: 'offline-1', codigo: 'T-OFF', cantidad_guias: 2 }])
  })

  it('leaves pallets without an open tab untouched and tolerates empty input', () => {
    const pallets = [{ id: 5, cantidad_guias: 1 }]
    expect(mergePanelTarimas(pallets, [{ tarima: null }, {}])).toEqual(pallets)
    expect(mergePanelTarimas(undefined, undefined)).toEqual([])
  })
})
