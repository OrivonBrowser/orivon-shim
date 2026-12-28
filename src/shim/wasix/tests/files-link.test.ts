// `link()` has made the link when it answers, and `unlink` has removed the name: what the program, another program of the
// site and the page see from then on is on the disk, and a refusal is the call's own.

import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import type { Vfs } from '../kernel/vfs/vfs.js'
import { gate, site, type Before, type Site } from './support/two-kernels.js'

let here: Site | undefined

afterEach(async () => {
  await here?.end()
  here = undefined
})

const noCall = undefined as unknown as Call
const family = async (before?: Before): Promise<Vfs> => await (here as Site).family(before)
const of = (vfs: Vfs) => (here as Site).of(vfs)
const at = (path: string): string => join((here as Site).disk.root, path)

const link = async (vfs: Vfs, from: string, to: string): Promise<void> => { await of(vfs).makeHardLink(vfs, undefined, '/', from, false, '/', to) }
const unlink = async (vfs: Vfs, path: string): Promise<void> => { await of(vfs).unlinkFile(vfs, undefined, '/', path) }
const names = async (): Promise<string[]> => (await readdir(at('d'))).filter((name) => !name.startsWith('.')).sort()
const read = async (vfs: Vfs, path: string): Promise<string> => {
  const file = await of(vfs).openPath(vfs, noCall, { base: '/', path, follow: true, oflags: 0, rights: 2n, fdflags: 0 })
  try { return new TextDecoder().decode(await file.read(noCall, 100)) } finally { await file.release() }
}
const create = async (vfs: Vfs, path: string): Promise<void> => {
  await (await of(vfs).openPath(vfs, noCall, { base: '/', path, follow: true, oflags: Oflags.CREAT | Oflags.EXCL, rights: 64n, fdflags: 0 })).release()
}

describe('a link that has answered', () => {
  it('is two names of one file, for this family, another one and the disk', async () => {
    here = await site()
    const one = await family()
    await link(one, 'd/t1', 'd/lock')
    expect(await names()).toEqual(['lock', 't1', 't2'])
    const two = await family()
    for (const vfs of [one, two]) {
      expect((await vfs.stat('/', 'd/lock', true, undefined)).nlink).toBe(2n)
      expect(await read(vfs, 'd/lock')).toBe('first file')
    }
    await expect(create(two, 'd/lock')).rejects.toThrow()
    await expect(link(two, 'd/t2', 'd/lock')).rejects.toThrow()
  })

  it('leaves the file at the second name when the first is unlinked', async () => {
    here = await site()
    const vfs = await family()
    await link(vfs, 'd/t1', 'd/o1')
    await unlink(vfs, 'd/t1')
    expect([await names(), await readFile(at('d/o1'), 'utf8')]).toEqual([['o1', 't2'], 'first file'])
  })
})

describe('a link of a file that went meanwhile', () => {
  it('is refused, not answered and then lost', async () => {
    here = await site()
    const vfs = await family()
    await vfs.stat('/', 'd/t1', true, undefined)
    await rm(at('d/t1'))
    await expect(link(vfs, 'd/t1', 'd/o1')).rejects.toThrow()
    expect(await names()).toEqual(['t2'])
  })
})

describe('link then rename over the first name, as a safe replace does', () => {
  it('never leaves the first name missing', async () => {
    here = await site()
    await writeFile(at('d/new'), 'new file')
    const held = gate()
    let armed = false
    const writer = await family(async (call) => { if (armed && call === 'rename d/new d/t1') { held.reach(); await held.wait } })
    await link(writer, 'd/t1', 'd/bak')
    armed = true
    const renaming = of(writer).renamePath(writer, undefined, '/', 'd/new', '/', 'd/t1')
    await held.reached
    const other = await family()
    // The reader may wait for the change that is under way; it never finds no file.
    const reading = read(other, 'd/t1')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await names()).toEqual(['bak', 'new', 't1', 't2'])
    held.open()
    expect(await reading).toMatch(/^(first|new) file$/)
    await renaming
    expect([await read(await family(), 'd/t1'), await read(await family(), 'd/bak')]).toEqual(['new file', 'first file'])
  })
})
