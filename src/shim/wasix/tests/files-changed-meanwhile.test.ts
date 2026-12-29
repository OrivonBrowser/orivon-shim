// What happens to a name between a look and the call that acts on it: refused looks, a notice that overtakes an answer,
// a link another process makes. The call answers for what it did, and writes where Linux would.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeRecord, LINK_DIR } from '../../fs/link-store.js'
import { recordNameFor } from '../../fs/store-keys.js'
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
const family = async (before?: Before, after?: Before): Promise<Vfs> => await (here as Site).family(before, after)
const of = (vfs: Vfs) => (here as Site).of(vfs)
const at = (path: string): string => join((here as Site).disk.root, path)
const open = async (vfs: Vfs, path: string, oflags: number, rights = 2n) => await of(vfs).openPath(vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags: 0 })
const link = async (vfs: Vfs, from: string, to: string): Promise<void> => { await of(vfs).makeHardLink(vfs, undefined, '/', from, false, '/', to) }
const refusal = (): Error => Object.assign(new Error('too many calls'), { name: 'OrivonError', code: 'limit' })

describe('an exclusive create whose look at the link store is refused', () => {
  it('answers with the file it made', { timeout: 30_000 }, async () => {
    here = await site()
    await link(await family(), 'd/t2', 'd/other')
    let refusing = false
    const vfs = await family((call) => { if (refusing && call === `readFile ${LINK_DIR}/lock/free`) throw refusal() })
    await vfs.stat('/', 'd/t1', true, undefined)
    // Past what a look at the store answers for.
    await new Promise((resolve) => setTimeout(resolve, 600))
    refusing = true
    const file = await open(vfs, 'd/index.lock', Oflags.CREAT | Oflags.EXCL, 64n)
    await file.release()
    expect((await readdir(at('d'))).filter((name) => !name.startsWith('.')).sort()).toContain('index.lock')
  })
})

describe('a rename while a record cannot be read', () => {
  it('moves nothing until it can, so that the file keeps its mode', { timeout: 30_000 }, async () => {
    here = await site()
    await mkdir(at(LINK_DIR))
    await writeFile(at(join(LINK_DIR, recordNameFor('d/t1'))), encodeRecord('d/t1', { mode: 0o755 }))
    let refusing = true
    let moved = false
    const vfs = await family((call) => {
      if (refusing && call === `readFile ${LINK_DIR}/${recordNameFor('d/t1')}`) throw refusal()
      if (call === 'rename d/t1 d/moved') moved = true
    })
    const renaming = of(vfs).renamePath(vfs, undefined, '/', 'd/t1', '/', 'd/moved')
    // Longer than a refusal is waited out in one go.
    await new Promise((resolve) => setTimeout(resolve, 6000))
    expect(moved).toBe(false)
    refusing = false
    await renaming
    expect((await (await family()).stat('/', 'd/moved', true, undefined)).mode).toBe(0o755)
  })
})

describe('a create of a name another process makes a symbolic link meanwhile', () => {
  it('writes the link\'s target', async () => {
    here = await site()
    const stop = gate()
    let armed = false
    // Where the disk folds names, a new file is made with the flag that makes it only if nothing is there.
    const vfs = await family(async (call) => { if (armed && /^open d\/l wx?$/.test(call)) { armed = false; stop.reach(); await stop.wait } })
    await expect(vfs.stat('/', 'd/l', true, undefined)).rejects.toThrow()
    armed = true
    const opening = open(vfs, 'd/l', Oflags.CREAT | Oflags.TRUNC, 64n)
    await stop.reached
    await of(vfs).makeSymlink(vfs, undefined, 't2', '/', 'd/l')
    stop.open()
    const file = await opening
    await file.write(noCall, new TextEncoder().encode('through'))
    await file.release()
    expect([await readFile(at('d/t2'), 'utf8'), (await readFile(at('d/l'))).length]).toEqual(['through', 0])
  })
})

describe('a look at the link store that answers after the notice of a change', () => {
  it('is not remembered, so that a write goes where both names lead', async () => {
    here = await site()
    await link(await family(), 'd/t2', 'd/other')
    const stop = gate()
    let armed = false
    const a = await family(undefined, async (call) => { if (armed && call === `readFile ${LINK_DIR}/lock/free`) { armed = false; stop.reach(); await stop.wait } })
    const b = await family()
    await a.stat('/', 'd/t1', true, undefined)
    await new Promise((resolve) => setTimeout(resolve, 600))
    armed = true
    const looking = a.stat('/', 'd/nothing', true, undefined).catch(() => {})
    await stop.reached
    await link(b, 'd/t1', 'd/g')
    await new Promise((resolve) => setTimeout(resolve, 50))
    stop.open()
    await looking
    const file = await open(a, 'd/t1', Oflags.CREAT | Oflags.TRUNC, 64n)
    await file.write(noCall, new TextEncoder().encode('new bytes'))
    await file.release()
    const later = await family()
    const read = await open(later, 'd/g', 0)
    expect(new TextDecoder().decode(await read.read(noCall, 100))).toBe('new bytes')
    await read.release()
  })
})

vi.setConfig({ testTimeout: 15_000 })
