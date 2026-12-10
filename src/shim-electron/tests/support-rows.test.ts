import { describe, expect, it } from 'vitest'
import { LEVEL_OF_BEHAVIOUR, SUPPORT_ROWS, levelOf, type SupportRow } from '../support-rows.js'

const row = (fields: Partial<SupportRow>): SupportRow => ({
  api: 'app.dock', kind: 'static', behaviour: 'inert', note: 'There is no dock.', report: 'does nothing', side: 'main', ...fields
})

describe('the Electron support rows', () => {
  it('reads a row\'s level off its behaviour', () => {
    expect(LEVEL_OF_BEHAVIOUR).toEqual({
      works: 'full', partial: 'partial', different: 'different', inert: 'different', rejects: 'unsupported', throws: 'unsupported'
    })
    expect(levelOf(row({ behaviour: 'works' }))).toBe('full')
    expect(levelOf(row({ behaviour: 'inert' }))).toBe('different')
    expect(levelOf(row({ behaviour: 'rejects' }))).toBe('unsupported')
  })

  it('keeps the level a row states, which is how a row says security', () => {
    expect(levelOf(row({ behaviour: 'different', level: 'security' }))).toBe('security')
  })

  it('names every row once', () => {
    const names = SUPPORT_ROWS.map((each) => `${each.kind} ${each.api}`)
    expect(new Set(names).size).toBe(names.length)
  })
})
