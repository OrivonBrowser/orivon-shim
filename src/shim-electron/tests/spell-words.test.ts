// The spell checker's words of a persistent session, across runs.

import { describe, expect, it } from 'vitest'
import { createSpellWords } from '../spell-words.js'

function disk () {
  let text: string | undefined
  return { load: async () => { if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return text }, save: async (next: string) => { text = next } }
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

  it('are not written over by a file that could not be read, and are there once it can', async () => {
    const file = disk()
    await file.save('kept')
    let refused = true
    const reported: unknown[] = []
    const words = createSpellWords({ load: async () => { if (refused) throw Object.assign(new Error('refused'), { code: 'EACCES' }); return await file.load() }, save: file.save }, (error) => { reported.push(error) })
    words.add('new')
    await settled()
    expect([await file.load(), await words.list(), reported.length]).toEqual(['kept', ['new'], 1])
    refused = false
    words.add('next')
    await settled()
    expect((await file.load()).split('\n').sort()).toEqual(['kept', 'new', 'next'])
  })

  it('takes none in a session kept in memory', async () => {
    const words = createSpellWords(undefined, () => {})
    expect([words.add('a'), words.remove('a'), await words.list()]).toEqual([false, false, []])
  })
})
