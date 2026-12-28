// A program sees Linux's rules for names whatever disk the browser is on. Here the disk refuses, words and allows what
// Windows does, so that the rules are held on every system; on Windows itself the programs of files.test.ts hold them too.

import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { WasiFs } from '../../wasi/context.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call, OpenFile } from '../kernel/types.js'
import { errnoIn, errnoOf, type ErrnoName } from '../kernel/vfs/errno.js'
import { withLinuxNames } from '../kernel/vfs/linux-names.js'
import { makeDirectory, renamePath } from '../kernel/vfs/names.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

const noCall = undefined as unknown as Call
const READ = 2n
const WRITE = 64n

const refused = (platformCode: string): Error => Object.assign(new Error(platformCode), { name: 'OrivonError', code: platformCode === 'ENOENT' ? 'notFound' : 'denied', platformCode })

/** The disk as Windows has it: no ENOTDIR, a folder may replace a file, and what is open is not moved over nor out of its folder. */
function windowsDisk (fs: WasiFs): WasiFs {
  const open = new Map<object, string>()
  const worded = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      throw (error as { platformCode?: string }).platformCode === 'ENOTDIR' ? refused('ENOENT') : error
    }
  }
  return {
    stat: async (path) => await worded(async () => await fs.stat(path)),
    readdir: (async (path: string) => await worded(async () => await fs.readdir(path))) as WasiFs['readdir'],
    mkdir: async (path, options) => { await worded(async () => { await fs.mkdir(path, options) }) },
    rm: async (path, options) => { await worded(async () => { await fs.rm(path, options) }) },
    open: async (path, flags) => {
      const handle = await worded(async () => await fs.open(path, flags))
      open.set(handle, path)
      const close = handle.close.bind(handle)
      return Object.assign(handle, { close: async () => { open.delete(handle); await close() } })
    },
    rename: async (from, to) => {
      const at = [...open.values()]
      const source = await worded(async () => await fs.stat(from))
      const target = await fs.stat(to).catch(() => undefined)
      if (at.includes(to) || at.some((path) => path.startsWith(`${from}/`)) || target?.isDirectory === true) throw refused('EPERM')
      if (source.isDirectory && target !== undefined) await fs.rm(to)
      await worded(async () => { await fs.rename(from, to) })
      for (const [handle, path] of open) if (path === from) open.set(handle, to)
    }
  }
}

async function world (): Promise<{ vfs: Vfs, fs: WasiFs }> {
  disk = await createRealDiskFs()
  const fs = disk.orivon.fs
  return { fs, vfs: new Vfs({ ...fs, ...withLinuxNames(windowsDisk(fs), true) }) }
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)
const open = async (vfs: Vfs, path: string, oflags = 0, rights = READ): Promise<OpenFile> =>
  await openPath(vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags: 0 })
const put = async (vfs: Vfs, path: string, content: string): Promise<void> => {
  const file = await open(vfs, path, Oflags.CREAT, WRITE)
  await file.write(noCall, new TextEncoder().encode(content))
  await file.release()
}
const read = async (vfs: Vfs, path: string): Promise<string> => {
  const file = await open(vfs, path)
  const content = text(await file.read(noCall, 100))
  await file.release()
  return content
}
const rename = async (vfs: Vfs, from: string, to: string): Promise<void> => { await renamePath(vfs, undefined, '/', from, '/', to) }
/** The refusal the kernel turns into this errno. */
const refusal = (name: ErrnoName) => (error: unknown): boolean => errnoIn(error) === errnoOf(name)

describe('names on a disk of Windows', () => {
  it('a path through a file is ENOTDIR, and one through nothing ENOENT', async () => {
    const { vfs } = await world()
    await put(vfs, '/f', 'x')
    await expect(open(vfs, '/f/x')).rejects.toSatisfy(refusal('ENOTDIR'))
    await expect(vfs.stat('/', '/f/x/y', true, undefined)).rejects.toSatisfy(refusal('ENOTDIR'))
    await expect(makeDirectory(vfs, undefined, '/', '/f/x')).rejects.toSatisfy(refusal('ENOTDIR'))
    await expect(open(vfs, '/none/x')).rejects.toSatisfy(refusal('ENOENT'))
  })

  it('files that are not there cost one call each, once their folder is known', async () => {
    const asked: string[] = []
    disk = await createRealDiskFs()
    const windows = windowsDisk(disk.orivon.fs)
    const fs = withLinuxNames({
      ...windows,
      stat: async (path) => { asked.push(`stat ${path}`); return await windows.stat(path) },
      open: async (path, flags) => { asked.push(`open ${path}`); return await windows.open(path, flags) }
    }, true)
    await fs.mkdir('d')
    for (const name of ['d/a', 'd/b', 'd/c']) await expect(fs.open(name, 'r')).rejects.toSatisfy(refusal('ENOENT'))
    expect(asked).toEqual(['open d/a', 'stat d', 'open d/b', 'open d/c'])
    await fs.rm('d', { recursive: true })
    await (await fs.open('d', 'w')).close()
    await expect(fs.open('d/a', 'r')).rejects.toSatisfy(refusal('ENOTDIR'))
  })

  it('a folder never takes the place of a file, nor of a folder with something in it', async () => {
    const { vfs } = await world()
    await makeDirectory(vfs, undefined, '/', '/d')
    await makeDirectory(vfs, undefined, '/', '/full')
    await put(vfs, '/f', 'kept')
    await put(vfs, '/full/x', 'kept too')
    await expect(rename(vfs, '/d', '/f')).rejects.toSatisfy(refusal('ENOTDIR'))
    await expect(rename(vfs, '/d', '/full')).rejects.toSatisfy(refusal('ENOTEMPTY'))
    await expect(rename(vfs, '/f', '/d')).rejects.toSatisfy(refusal('EISDIR'))
    expect(await read(vfs, '/f')).toBe('kept')
    expect(await read(vfs, '/full/x')).toBe('kept too')
  })

  it('a folder takes the place of an empty one, and leaves nothing beside it', async () => {
    const { vfs, fs } = await world()
    await makeDirectory(vfs, undefined, '/', '/in')
    await makeDirectory(vfs, undefined, '/', '/in/a')
    await makeDirectory(vfs, undefined, '/', '/in/empty')
    await put(vfs, '/in/a/x', 'moved')
    await rename(vfs, '/in/a', '/in/empty')
    expect(await read(vfs, '/in/empty/x')).toBe('moved')
    expect(await fs.readdir('in')).toEqual(['empty'])
  })

  it('a file takes the name of one that is open, which goes on being read', async () => {
    const { vfs, fs } = await world()
    await makeDirectory(vfs, undefined, '/', '/in')
    await put(vfs, '/in/old', 'old')
    await put(vfs, '/in/new', 'new')
    const old = await open(vfs, '/in/old')
    await rename(vfs, '/in/new', '/in/old')
    expect(text(await old.read(noCall, 100))).toBe('old')
    await old.release()
    expect(await read(vfs, '/in/old')).toBe('new')
    expect(await fs.readdir('in')).toEqual(['old'])
  })

  it('a folder moves with a file open in it, which is read and written at its new place', async () => {
    const { vfs } = await world()
    await makeDirectory(vfs, undefined, '/', '/d')
    await put(vfs, '/d/f', 'in')
    const file = await open(vfs, '/d/f', 0, READ | WRITE)
    await rename(vfs, '/d', '/e')
    expect(text(await file.read(noCall, 100))).toBe('in')
    await file.write(noCall, new TextEncoder().encode(' it'))
    await file.release()
    expect(await read(vfs, '/e/f')).toBe('in it')
  })
})
