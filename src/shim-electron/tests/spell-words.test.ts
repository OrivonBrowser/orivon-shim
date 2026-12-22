// The spell checker's words of a persistent session, across runs.

import { describe, expect, it } from 'vitest'
import { createSpellWords } from '../spell-words.js'

function disk () {
  let text: string | undefined
  return { load: async () => { if (text === undefined) throw new Error('ENOENT'); return text }, save: async (next: string) => { text = next } }
}

const settled = async (): Promise<void> => { await new Promise<void>((resolve) => { setTimeout(resolve, 10) }) }

describe('spell checker words', () => {
  it('are there after a restart, and a removed one is not', async () => {
    const file = disk()
    const first = createSpellWords(file, () => {})
    expect([first.add('orivon'), first.add('orivon'), first.add(' x'), first.add('shim')]).toEqual([true, false, false, true])
    await settled()
    const second = createSpellWords(file, () => {})
    expect(await second.list()).toEqual(['orivon', 'shim'])
    expect([second.remove('shim'), second.remove('none')]).toEqual([true, false])
    await settled()
    expect(await createSpellWords(file, () => {}).list()).toEqual(['orivon'])
  })

  it('takes none in a session kept in memory', async () => {
    const words = createSpellWords(undefined, () => {})
    expect([words.add('a'), words.remove('a'), await words.list()]).toEqual([false, false, []])
  })
})
