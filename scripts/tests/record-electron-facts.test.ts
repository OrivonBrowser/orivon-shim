// The facts recorded from a real Electron stay one for each case file. Recording them needs ORIVON_ELECTRON, so no run
// of the tests does.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FACTS_FILE, caseNames, mergeFacts, neutralPaths, type ElectronFacts } from '../record-electron-facts.ts'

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

it('writes no folder of the computer that records into what a case answered', () => {
  const answered = JSON.stringify({ path: '/var/work/electron-facts-Ab12/tmp/ext-Cd34/mv4', error: 'at /var/work/electron-facts-Ab12' })
  expect(JSON.parse(neutralPaths(answered, '/var/work/electron-facts-Ab12'))).toEqual({ path: '/tmp/electron-facts/tmp/ext-Cd34/mv4', error: 'at /tmp/electron-facts' })
})
