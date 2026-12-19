import { describe, it, expect } from 'vitest'
import { toTitleCase, toTitleCaseOrNull } from '../shared/utils/nameCase.js'

describe('toTitleCase', () => {
  it.each([
    ['JOSE ANDRES ALVAREZ', 'Jose Andres Alvarez'],
    ['pedro rios', 'Pedro Rios'],
    ['  maria   de LOS angeles  ', 'Maria de los Angeles'],
    ['JOSE FRANCISCO LOPEZ BOLAÑOS', 'Jose Francisco Lopez Bolaños'],
    ['ÁNGEL MUÑOZ', 'Ángel Muñoz'],
    ["o'brien", "O'Brien"],
    ['perez-gil', 'Perez-Gil'],
    ['DE LA CRUZ JUAN', 'De la Cruz Juan'],
    ['Carlos III', 'Carlos III'],
    ['Esmeralda Arellanes', 'Esmeralda Arellanes'],
  ])('%s -> %s', (input, expected) => expect(toTitleCase(input)).toBe(expected))

  it('keeps null, undefined and empty values safe', () => {
    expect(toTitleCase(null)).toBeNull()
    expect(toTitleCase(undefined)).toBeUndefined()
    expect(toTitleCase('   ')).toBe('')
    expect(toTitleCaseOrNull('  ')).toBeNull()
  })
  it('is idempotent', () => {
    const once = toTitleCase('JUAN DE DIOS PEREZ')
    expect(toTitleCase(once)).toBe(once)
  })
})
