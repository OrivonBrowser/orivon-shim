// A new file or folder has the mode it was made with, never one kept of an older file of its name: left by what removed
// the file without the shim, by a program ended between the two removals, or by a removal that was never written.

import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeRecord, LINK_DIR } from '../../fs/link-store.js'
import { recordNameFor } from '../../fs/store-keys.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import { unlinkFile } from '../kernel/vfs/names.js'
import { site, type Site } from './support/two-kernels.js'

let here: Site | undefined

afterEach(async () => {
  await here?.end()
  here = undefined
})

const noCall = undefined as unknown as Call

describe('a record left at a name', () => {
  it.each([
    ['created with `w`', Oflags.CREAT | Oflags.TRUNC],
    ['created without emptying', Oflags.CREAT],
    ['created exclusively', Oflags.CREAT | Oflags.EXCL],
    ['made as a folder', undefined]
  ])('is not the mode of a file %s', async (_, oflags) => {
    here = await site()
    await mkdir(join(here.disk.root, LINK_DIR))
    await writeFile(join(here.disk.root, LINK_DIR, recordNameFor('d/new')), encodeRecord('d/new', { mode: 0o400 }))
    const vfs = await here.family()
    if (oflags === undefined) await here.of(vfs).makeDirectory(vfs, undefined, '/', 'd/new')
    else await (await here.of(vfs).openPath(vfs, noCall, { base: '/', path: 'd/new', follow: true, oflags, rights: 64n, fdflags: 0 })).release()
    const later = await here.family()
    expect((await later.stat('/', 'd/new', true, undefined)).mode).not.toBe(0o400)
  })

  it('stays with the file it is of, which `w` does not make anew', async () => {
    here = await site()
    await mkdir(join(here.disk.root, LINK_DIR))
    await writeFile(join(here.disk.root, LINK_DIR, recordNameFor('d/t1')), encodeRecord('d/t1', { mode: 0o700 }))
    const vfs = await here.family()
    await (await here.of(vfs).openPath(vfs, noCall, { base: '/', path: 'd/t1', follow: true, oflags: Oflags.CREAT | Oflags.TRUNC, rights: 64n, fdflags: 0 })).release()
    expect((await (await here.family()).stat('/', 'd/t1', true, undefined)).mode).toBe(0o700)
  })
})

describe('a record set over a removal that is not written yet', () => {
  it('is removed from the store when it goes again', async () => {
    vi.resetModules()
    const records = await import('../../fs/records.js')
    const links = await import('../../fs/link-store.js')
    const disk = await createRealDiskFs()
    try {
      links.useLinkFs(disk.orivon.fs)
      records.setRecord('f', { mode: 0o400 })
      await records.flushRecords()
      records.holdingWrites(() => { records.setRecord('f', null) })
      records.holdingWrites(() => { records.setRecord('f', { mode: 0o600 }) })
      records.holdingWrites(() => { records.setRecord('f', null) })
      await records.flushRecords()
      expect(existsSync(join(disk.root, LINK_DIR, recordNameFor('f')))).toBe(false)
    } finally {
      await disk.cleanup()
    }
  })
})


describe('the number of a file made where another was removed', () => {
  it('is the same while the file is open and once it is closed', async () => {
    here = await site()
    const vfs = await here.family()
    const open = async () => await here!.of(vfs).openPath(vfs, noCall, { base: '/', path: 'again', follow: true, oflags: Oflags.CREAT, rights: 64n, fdflags: 0 })
    await (await open()).release()
    await unlinkFile(vfs, noCall, '/', 'again')
    const made = await open()
    const while_ = (await vfs.stat('/', 'again', true, undefined)).ino
    await made.release()
    expect((await vfs.stat('/', 'again', true, undefined)).ino).toBe(while_)
  })
})
