// A program that meets the files of a hard link while another kernel of the site is making or ending one: it reads the
// whole file, never an empty one or none, and what it writes goes where both names lead.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Call } from '../kernel/types.js'
import type { Vfs } from '../kernel/vfs/vfs.js'
import { gate, site, type Before, type Site } from './support/two-kernels.js'

let here: Site

afterEach(async () => { await here.end() })

const noCall = undefined as unknown as Call
const open = async (vfs: Vfs, path: string, rights = 2n) => await here.of(vfs).openPath(vfs, noCall, { base: '/', path, follow: true, oflags: 0, rights, fdflags: 0 })
const read = async (vfs: Vfs, path: string): Promise<string> => {
  const file = await open(vfs, path)
  try { return new TextDecoder().decode(await file.read(noCall, 100)) } finally { await file.release() }
}
const link = async (vfs: Vfs, from: string, to: string): Promise<void> => { await here.of(vfs).makeHardLink(vfs, undefined, '/', from, false, '/', to) }

/** A site with one hard link, one kernel that has looked at it, and another whose store calls stop at `at`. */
async function two (at: RegExp, nth = 1): Promise<{ a: Vfs, b: Vfs, stop: ReturnType<typeof gate>, arm: () => void }> {
  here = await site()
  const stop = gate()
  let armed = false
  const before: Before = async (call) => {
    if (!armed || !at.test(call) || --nth > 0) return
    armed = false
    stop.reach()
    await stop.wait
  }
  const first = await here.family()
  await link(first, 'd/t2', 'd/other')
  const a = await here.family()
  const b = await here.family(before)
  // What a knows of the store is now in its memory.
  await expect(a.stat('/', 'd/nothing', true, undefined)).rejects.toThrow()
  return { a, b, stop, arm: () => { armed = true } }
}

/** What `run` answers while `b` is stopped half way; `b` goes on once it has answered or waited a moment. */
async function during<T> (stop: ReturnType<typeof gate>, run: () => Promise<T>): Promise<T> {
  await stop.reached
  // The notice of the change is under way.
  await new Promise((resolve) => setTimeout(resolve, 20))
  const answer = run()
  answer.catch(() => {})
  await Promise.race([answer.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 100))])
  stop.open()
  return await answer
}

describe('a link another kernel is making', () => {
  it.each([
    ['the file has moved and nothing is at its name yet', /^open d\/t1 wx/],
    ['its name is an empty file, with no entry for it yet', /^open d\/g wx/]
  ])('%s: the name still reads as the whole file', async (_, at) => {
    const { a, b, stop, arm } = await two(at)
    arm()
    const linking = link(b, 'd/t1', 'd/g')
    expect(await during(stop, async () => await read(a, 'd/t1'))).toBe('first file')
    await linking
  })

  it('what is written into the name meanwhile is in the file both names lead to', async () => {
    const { a, b, stop, arm } = await two(/^open d\/g wx/)
    arm()
    const linking = link(b, 'd/t1', 'd/g')
    await during(stop, async () => {
      const file = await open(a, 'd/t1', 2n | 64n)
      await file.write(noCall, new TextEncoder().encode('FIRST'))
      await file.release()
    })
    await linking
    const later = await here.family()
    expect([await read(later, 'd/t1'), await read(later, 'd/g')]).toEqual(['FIRST file', 'FIRST file'])
  })
})

describe('a link another kernel is ending', () => {
  it('the name that stays still reads as the whole file', async () => {
    const { a, b, stop, arm } = await two(/^rm \.orivon-shim-links\/[0-9a-f]{16}/, 2)
    expect(await read(a, 'd/other')).toBe('second file')
    await expect(a.stat('/', 'd/nothing2', true, undefined)).rejects.toThrow()
    arm()
    const unlinking = here.of(b).unlinkFile(b, undefined, '/', 'd/t2')
    expect(await during(stop, async () => await read(a, 'd/other'))).toBe('second file')
    await unlinking
    expect(await readFile(join(here.disk.root, 'd/other'), 'utf8')).toBe('second file')
  })
})
