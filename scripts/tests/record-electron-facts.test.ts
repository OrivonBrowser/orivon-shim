// The facts recorded from a real Electron stay one for each case file. Recording them needs ORIVON_ELECTRON, so no run
// of the tests does.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FACTS_FILE, caseNames, mergeFacts, type ElectronFacts } from '../record-electron-facts.ts'

describe('the recorded Electron facts', () => {
  it('hold an answer for every case, and none for a case that is gone', () => {
    const recorded = JSON.parse(readFileSync(FACTS_FILE, 'utf8')) as ElectronFacts
    expect(Object.keys(recorded.facts)).toEqual(caseNames())
    expect(recorded.platform).toBe('linux')
  })

  it('keep the answers of the cases not run, and drop those with no case', () => {
    const previous = { electron: '1', platform: 'linux', facts: { b: 'old', gone: 1, c: 'kept' } }
    const merged = mergeFacts(previous, { electron: '2', platform: 'linux', facts: { b: 'new', a: 'first' } }, ['a', 'b', 'c'])
    expect(merged).toEqual({ electron: '2', platform: 'linux', facts: { a: 'first', b: 'new', c: 'kept' } })
    expect(Object.keys(merged.facts)).toEqual(['a', 'b', 'c'])
  })
})
