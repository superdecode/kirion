import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

const src = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

describe('offline refetch guard is applied to every validation query', () => {
  it('ValidarPorDestino guards the folio query', () => {
    expect(src('modules/Despacho/components/ValidarPorDestino.jsx')).toMatch(/keepOnScreenWhenOffline\([^\n]*getFolio\(folioId\)/)
  })
  it('ValidacionRecepcion guards the summary query', () => {
    expect(src('modules/Recepcion/pages/ValidacionRecepcion.jsx')).toMatch(/keepOnScreenWhenOffline\([^\n]*fetchValidationSummary\(id\)/)
  })
})
