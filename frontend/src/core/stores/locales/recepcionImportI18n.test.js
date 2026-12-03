import { describe, expect, it, vi } from 'vitest'
import { errorText, reviewNotesFor } from '../../import/importFlow'
import { recepcionImportDefinition as definition } from '../../../modules/Recepcion/import/recepcionImportDefinition'
import es from './es.js'
import zh from './zh.js'

vi.mock('../../services/api.js', () => ({ default: {} }))

const prefix = 'import.recepcion.'
const keys = (dict) => Object.keys(dict).filter((key) => key.startsWith(prefix)).sort()
const placeholders = (value) => value.match(/\{\w+\}/g)?.sort() ?? []

describe('textos del importador de Recepción', () => {
  it('incluye en ambos idiomas todas las claves de la definición y los avisos de cupo', () => {
    const required = [
      definition.recordsScreenKey, ...definition.instructionKeys, ...Object.values(definition.errorKeys),
      ...definition.columns.map(({ helpKey }) => helpKey),
      ...definition.previewColumns.map(({ labelKey }) => labelKey),
      ...['plan', 'planExceeds', 'planUses'].map((key) => `${prefix}note.${key}`),
    ]
    expect(keys(es)).toEqual(expect.arrayContaining(required))
    expect(keys(zh)).toEqual(keys(es))
    for (const key of keys(es)) {
      expect(es[key], key).toBeTruthy()
      expect(zh[key], key).toMatch(/\p{Script=Han}/u)
      expect(placeholders(zh[key]), key).toEqual(placeholders(es[key]))
    }
  })

  it('traduce los errores del servidor en ambos idiomas', () => {
    const codes = [
      'REQUIRED', 'BAD_DATE', 'FUTURE_DATE', 'UNKNOWN_OPERATOR', 'BAD_CODE', 'DUPLICATE_IN_FILE',
      'DUPLICATE_EXISTING', 'UNKNOWN_ORDER', 'AMBIGUOUS_ORDER', 'ORDER_CANCELLED',
      'ORDER_VALIDATION_MODE_REQUIRED', 'BOX_NOT_PENDING', 'PLAN_LIMIT_REACHED', 'TOO_LONG',
      'NO_ROWS', 'TOO_MANY_ROWS', 'INVALID_ROWS', 'REQUEST_TOO_LARGE',
      'GROUP_REJECTED', 'IMPORT_FAILED', 'NOT_PROCESSED',
    ]
    for (const dict of [es, zh]) {
      for (const code of codes) {
        const message = errorText((key) => dict[key], code, definition.errorKeys)
        expect(message, code).toBeTruthy()
        expect(message, code).not.toBe(dict['import.error.UNKNOWN'])
      }
    }
  })

  it('interpola los avisos de cupo en chino', () => {
    const notes = reviewNotesFor(definition, {
      planLimit: { limit: 50, used: 48, remaining: 2, requested: 5, rejected: 3 },
    }, (key) => zh[key])
    expect(notes).toHaveLength(2)
    expect(notes.join(' ')).not.toMatch(/\{\w+\}/)
  })
})
