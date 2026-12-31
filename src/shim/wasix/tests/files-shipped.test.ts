// A file the site serves a program is what the program finds at its path, whatever the app has there of its own: a file, a
// folder, a link or a name of a hard link, made before the file was shipped or by the program that has it.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { E } from '../errno.js'
import type { Call } from '../kernel/types.js'
import type { Vfs } from '../kernel/vfs/vfs.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import { site, type Site } from './support/two-kernels.js'

let here: Site

beforeEach(async () => { here = await site() })
afterEach(async () => { await here.end() })

const noCall = undefined as unknown as Call
const READ = 2n
const at = (path: string): string => join(here.disk.root, path)
const start = async (shipped?: Readonly<Record<string, string>>): Promise<Vfs> => await here.family(undefined, undefined, shipped)
const read = async (vfs: Vfs, path: string): Promise<string> => {
  const file = await here.of(vfs).openPath(vfs, noCall, { base: '/', path, follow: true, oflags: 0, rights: READ, fdflags: 0 })
  try { return new TextDecoder().decode(await file.read(noCall, 100)) } finally { await file.release() }
}
/** The errno of a refusal, or the word of the fs below, which a program is told as EACCES. */
const errno = async (work: Promise<unknown>): Promise<unknown> => await work.then(() => 'done', (error: { errno?: number, code?: string }) => error.errno ?? error.code)

describe('a shipped file where the app has something of its own', () => {
  it('is read, where the app\'s file has a second name', async () => {
    const before = await start()
    await here.of(before).makeHardLink(before, noCall, '/', 'd/t1', false, '/', 'd/other')
    const vfs = await start({ 'd/t1': 'shipped' })
    expect(await read(vfs, 'd/t1')).toBe('shipped')
    expect((await vfs.stat('/', 'd/t1', false, noCall)).size).toBe(7n)
    expect(await read(vfs, 'd/other')).toBe('first file')
  })

  it('is read, where the app has a symbolic link, though it is empty as a link\'s file is', async () => {
    const before = await start()
    await here.of(before).makeSymlink(before, noCall, 't1', '/', 'd/link')
    expect(await read(before, 'd/link')).toBe('first file')
    const vfs = await start({ 'd/link': '' })
    expect(await read(vfs, 'd/link')).toBe('')
    expect(await errno(vfs.readlink('/', 'd/link', noCall))).toBe(E.INVAL)
    // The app's link is as it was for a program that is given no such file.
    expect(await read(await start(), 'd/link')).toBe('first file')
  })

  it('is read, and listed, where the app has a file in the place of its folder or a folder in its own', async () => {
    await writeFile(at('lib'), 'a file')
    await mkdir(at('d/x.jar'))
    const vfs = await start({ 'lib/a.jar': 'shipped', 'd/x.jar': 'the jar' })
    expect(await read(vfs, 'lib/a.jar')).toBe('shipped')
    expect((await vfs.fs.stat('lib')).isDirectory).toBe(true)
    expect(await vfs.fs.readdir('lib')).toEqual(['a.jar'])
    expect(await (await vfs.fs.open('lib', 'r')).stat()).toMatchObject({ isDirectory: true })
    expect(await read(vfs, 'd/x.jar')).toBe('the jar')
  })

  it('is found by a name the disk keeps under another', async () => {
    const vfs = await start({ 'd/aux.dat': 'shipped', 'con/x': 'in a folder' })
    expect([await read(vfs, 'd/aux.dat'), await read(vfs, 'con/x')]).toEqual(['shipped', 'in a folder'])
    expect(await vfs.fs.readdir('d')).toContain('aux.dat')
  })
})

describe('a program that changes a shipped file', () => {
  it('gets no second name of it, which would be of the app\'s own file there', async () => {
    const vfs = await start({ 'd/t1': 'shipped', new: 'no file of the app\'s' })
    for (const path of ['d/t1', 'new']) expect(await errno(here.of(vfs).makeHardLink(vfs, noCall, '/', path, false, '/', `${path}.2`))).toBe(E.XDEV)
    expect(await read(vfs, 'd/t1')).toBe('shipped')
  })

  it('is refused, on a site with hard links too, and the app\'s own file there stays', async () => {
    const before = await start()
    await here.of(before).makeHardLink(before, noCall, '/', 'd/t2', false, '/', 'd/t3')
    const vfs = await start({ 'd/t1': 'shipped' })
    const { unlinkFile, renamePath } = here.of(vfs)
    expect(await errno(unlinkFile(vfs, noCall, '/', 'd/t1'))).toBe('denied')
    expect(await errno(renamePath(vfs, noCall, '/', 'd/t1', '/', 'd/moved'))).toBe('denied')
    expect(await errno(renamePath(vfs, noCall, '/', 'd/t2', '/', 'd/t1'))).toBe('denied')
    // The shipped file would stay behind.
    expect(await errno(renamePath(vfs, noCall, '/', 'd', '/', 'e'))).toBe('denied')
    expect(await read(vfs, 'd/t1')).toBe('shipped')
    expect(await readFile(at('d/t1'), 'utf8')).toBe('first file')
  })
})

describe('a shipped file that a program takes for a folder', () => {
  it('is there still after names were looked for below it, as a loader of modules looks for x.js/package.json', async () => {
    const vfs = await start({ 'lib/x.js': 'shipped' })
    const { openPath } = here.of(vfs)
    for (const name of ['package.json', 'index.js', 'index.json', 'index.node']) expect(await errno(vfs.stat('/', `lib/x.js/${name}`, true, noCall))).not.toBe('done')
    // Once a few names in one place were asked for, the others are listed ahead of the program (kernel/vfs/stat-ahead.ts).
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await errno(openPath(vfs, noCall, { base: '/', path: 'lib/x.js', follow: true, oflags: Oflags.DIRECTORY, rights: READ, fdflags: 0 }))).toBe(E.NOTDIR)
    expect((await vfs.fs.stat('lib/x.js')).isFile).toBe(true)
  })
})

describe('a sign that somebody else was at work, who tells nobody', () => {
  it('makes old what was said since of a folder the site ships from an older listing of it', async () => {
    const vfs = await start({ 'lib/x.js': 'shipped' })
    await mkdir(at('lib'))
    await writeFile(at('lib/own.js'), '')
    const isThere = async (path: string): Promise<boolean> => await vfs.stat('/', path, true, noCall).then(() => true, () => false)
    // The folder is listed for this one.
    expect(await isThere('lib/none.js')).toBe(false)
    await writeFile(at('lib/late.js'), 'made')
    await new Promise((resolve) => setTimeout(resolve, 10))
    await writeFile(at('d/mark'), '')
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Nothing has told it yet.
    await isThere('lib/late.js')
    expect(await isThere('d/mark')).toBe(true)
    expect(await isThere('lib/late.js')).toBe(true)
  })
})
