import { describe, it, expect } from 'vitest'
import { buildFolioListParams } from './folioListParams'

describe('buildFolioListParams', () => {
  it('sends no params for the plain list (keeps the offline snapshot path)', () => {
    expect(buildFolioListParams({ importedOnly: false, search: 'abc' })).toEqual({})
  })

  it('sends imported=1 alone when there is no search text', () => {
    expect(buildFolioListParams({ importedOnly: true, search: '' })).toEqual({ imported: 1 })
    expect(buildFolioListParams({ importedOnly: true, search: '   ' })).toEqual({ imported: 1 })
  })

  it('sends the trimmed search text as referencia in the Importados view', () => {
    expect(buildFolioListParams({ importedOnly: true, search: '  Lote 7 ' })).toEqual({ imported: 1, referencia: 'Lote 7' })
  })

  it('caps the term at 255 characters like the server', () => {
    expect(buildFolioListParams({ importedOnly: true, search: 'x'.repeat(300) }).referencia).toHaveLength(255)
  })

  it('tolerates missing input', () => {
    expect(buildFolioListParams()).toEqual({})
    expect(buildFolioListParams({ importedOnly: true })).toEqual({ imported: 1 })
  })
})
