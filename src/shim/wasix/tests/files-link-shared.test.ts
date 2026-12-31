// A program that meets the files of a hard link while another kernel of the site is making or ending one: it reads the
// whole file, never an empty one or none, and what it writes goes where both names lead.

import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LINK_DIR } from '../../fs/link-store.js'
import { STORE_CHANGE } from '../../worker/sync-channel.js'
import type { Call } from '../kernel/types.js'
import type { Vfs } from '../kernel/vfs/vfs.js'
import { gate, site, type Before, type Site } from './support/two-kernels.js'

let here: Site

afterEach(async () => { vi.unstubAllGlobals(); await here.end() })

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

describe('a link another kernel made before it gave a lock back', () => {
  it('counts for who has the lock next, though the notice of it is still on its way', async () => {
    here = await site()
    const serves = await here.family()
    await link(serves, 'd/t2', 'd/other')
    const change = (globalThis as { [STORE_CHANGE]?: (order: readonly string[]) => Promise<unknown> })[STORE_CHANGE] as (order: readonly string[]) => Promise<unknown>
    vi.stubGlobal('BroadcastChannel', class { postMessage (): void {} close (): void {} })
    const next = await here.family()
    expect((await next.stat('/', 'd/t1', true, undefined)).nlink).toBe(1n)
    // As the page makes it for a program: written out only once it is to stay.
    await change(['linking', 'd/t1', 'd/g'])
    const flock = 32
    here.of(next).answered(next.fresh, noCall, 'syscall', [flock], 0)
    expect((await next.stat('/', 'd/t1', true, undefined)).nlink).toBe(2n)
  })
})

describe('a file held open whose bytes another kernel put back under its last name', () => {
  it('has the size by that name that was set through the descriptor', async () => {
    here = await site()
    const a = await here.family()
    await link(a, 'd/t1', 'd/g')
    const file = await open(a, 'd/g', 2n | 64n)
    const b = await here.family()
    await here.of(b).unlinkFile(b, undefined, '/', 'd/t1')
    await new Promise((resolve) => setTimeout(resolve, 20))
    here.of(a).answered(a.fresh, noCall, 'syscall', [32], 0)
    expect((await a.stat('/', 'd/g', false, undefined)).size).toBe(10n)
    await (file as unknown as { setSize: (length: number) => Promise<void> }).setSize(4)
    expect((await a.stat('/', 'd/g', false, undefined)).size).toBe(4n)
    await file.write(noCall, new TextEncoder().encode('longer than it was'))
    expect((await a.stat('/', 'd/g', false, undefined)).size).toBe(18n)
    await file.release()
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

describe('a file with two names that somebody writes who tells nobody', () => {
  it.each(['opened', 'looked at by its name'])('is a sign that they were at work, once it is %s', async (how) => {
    here = await site()
    const vfs = await here.family()
    const { root } = here.disk
    await link(vfs, 'd/t1', 'd/other')
    const meets = async (): Promise<bigint> => {
      if (how !== 'opened') return (await vfs.stat('/', 'd/t1', true, undefined)).size
      const file = await open(vfs, 'd/t1')
      try { return (await file.stat(noCall)).size } finally { await file.release() }
    }
    const isThere = async (): Promise<boolean> => await vfs.stat('/', 'd/made', true, undefined).then(() => true, () => false)
    expect(await meets()).toBe(10n)
    expect(await isThere()).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 30))
    // The bytes of both names are in a file of the store of links.
    const bytes = (await readdir(join(root, LINK_DIR), { recursive: true })).map((name) => join(root, LINK_DIR, name)).find((path) => statSync(path).isFile() && readFileSync(path, 'utf8') === 'first file') as string
    writeFileSync(join(root, 'd/made'), 'made first')
    writeFileSync(bytes, 'and then this was written')
    expect(await meets()).toBe(25n)
    expect(await isThere()).toBe(true)
  })
})
