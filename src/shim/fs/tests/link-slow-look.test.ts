// A look at a name that was asked before the name became one of a hard link, and is answered after: what it says is old,
// and does not undo the link.

import { afterEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

/** Holds back the answer of the next `stat` of `path`, taken when it was asked, until the returned call. */
function holdStat (path: string): { asked: Promise<void>, answer: () => void } {
  const fs = (globalThis as unknown as { orivon: Orivon }).orivon.fs as unknown as { stat: (at: string) => Promise<unknown> }
  const stat = fs.stat
  let answer!: () => void
  let reached!: () => void
  const released = new Promise<void>((resolve) => { answer = resolve })
  const asked = new Promise<void>((resolve) => { reached = resolve })
  fs.stat = async (at) => {
    if (at !== path) return await stat(at)
    fs.stat = stat
    const found = await stat(at)
    reached()
    await released
    return found
  }
  return { asked, answer }
}

describe('a link made while a look at the name is in flight', () => {
  it.each([
    ['lstat', async (fs: typeof import('../fs.js')) => { await fs.promises.lstat('d/a') }],
    ['a typed listing', async (fs: typeof import('../fs.js')) => { await fs.promises.readdir('d', { withFileTypes: true }) }]
  ])('keeps both names reading the file (%s)', async (_name, look) => {
    const { fs } = await loadShim()
    await fs.promises.mkdir('d')
    await fs.promises.writeFile('d/a', 'content')
    const held = holdStat('d/a')
    const looking = look(fs)
    await held.asked
    await fs.promises.link('d/a', 'd/b')
    held.answer()
    await looking
    await fs.promises.appendFile('d/a', ' more')
    expect(await fs.promises.readFile('d/a', 'utf8')).toBe('content more')
    expect(await fs.promises.readFile('d/b', 'utf8')).toBe('content more')
  })
})
