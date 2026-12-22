// `fs` keeps Linux's rules whatever disk the browser is on. Here the disk does what macOS and Windows do, so the rules are
// held on every system that runs the tests.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')

let disk: RealDiskFs | undefined

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

/** The shim's fs on a page of `platform`, over a fresh directory whose calls `as` changes. */
async function load (platform: string, as: (made: RealDiskFs) => { fs: Partial<Orivon['fs']>, sync: Partial<RealDiskFs['syncFs']> }): Promise<{ fs: typeof import('../fs.js'), root: string }> {
  const made = disk = await createRealDiskFs()
  const { fs, sync } = as(made)
  vi.stubGlobal('navigator', { platform, locks: navigator.locks })
  vi.stubGlobal('orivon', { ...made.orivon, fs: { ...made.orivon.fs, ...fs }, [SYNCHRONOUS]: { fs: { ...made.syncFs, ...sync } } })
  return { fs: await import('../fs.js'), root: made.root }
}

describe('appending where the system writes where it is told, as macOS does', () => {
  /** A handle opened to append that takes the position it is given at its word. */
  const told = (flags: string): string => flags.startsWith('a') ? 'r+' : flags
  const macOS = (made: RealDiskFs): ReturnType<Parameters<typeof load>[1]> => ({
    fs: { open: async (path, flags) => await made.orivon.fs.open(path, told(flags)) },
    sync: { open: (path, flags) => made.syncFs.open(path, told(flags)) }
  })
  const LINES = 30

  it('two handles of one file lose nothing of each other', async () => {
    const { fs, root } = await load('MacIntel', macOS)
    await writeFile(join(root, 'log'), 'before\n')
    const handles = await Promise.all([fs.promises.open('log', 'a'), fs.promises.open('log', 'a')])
    await Promise.all(handles.map(async (handle, who) => {
      for (let at = 0; at < LINES; at++) await handle.write(`${who} ${at}\n`)
    }))
    for (const handle of handles) await handle.close()
    expect((await readFile(join(root, 'log'), 'utf8')).split('\n').filter(Boolean)).toHaveLength(1 + 2 * LINES)
  })

  it('nor do two descriptors written in turn', async () => {
    const { fs, root } = await load('MacIntel', macOS)
    await writeFile(join(root, 'log'), '')
    const [one, two] = [fs.openSync('log', 'a'), fs.openSync('log', 'a')]
    fs.writeSync(one, 'a')
    fs.writeSync(two, 'b')
    fs.writeSync(one, 'c')
    for (const fd of [one, two]) fs.closeSync(fd)
    expect(await readFile(join(root, 'log'), 'utf8')).toBe('abc')
  })
})

describe('a folder renamed onto a file where the system would replace the file, as Windows does', () => {
  const never = (): never => { throw new Error('the disk was asked to move the folder') }

  it('is ENOTDIR, and the file is left', async () => {
    const { fs, root } = await load('Win32', () => ({ fs: { rename: async () => never() }, sync: { rename: never } }))
    await mkdir(join(root, 'd'))
    await writeFile(join(root, 'f'), 'kept')
    await expect(fs.promises.rename('d', 'f')).rejects.toMatchObject({ code: 'ENOTDIR', syscall: 'rename' })
    expect(() => { fs.renameSync('d', 'f') }).toThrow(expect.objectContaining({ code: 'ENOTDIR', syscall: 'rename' }))
    expect(await readFile(join(root, 'f'), 'utf8')).toBe('kept')
  })

  it('leaves every other rename as it is', async () => {
    const { fs, root } = await load('Win32', () => ({ fs: {}, sync: {} }))
    await mkdir(join(root, 'd'))
    await writeFile(join(root, 'f'), 'moved')
    await fs.promises.rename('f', 'g')
    fs.renameSync('d', 'e')
    expect(await readFile(join(root, 'g'), 'utf8')).toBe('moved')
    expect((await fs.promises.stat('e')).isDirectory()).toBe(true)
  })
})
