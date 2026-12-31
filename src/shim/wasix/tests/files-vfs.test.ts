// The file system over orivon.fs, without a program: what each ordinary step costs in calls, and the links another part
// of the site made.

import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { encodeEntry, LINK_DIR } from '../../fs/link-store.js'
import { entryNameFor } from '../../fs/link-entry-name.js'
import { rootMarksWritten } from '../../fs/root-index.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import { E } from '../kernel/errno.js'
import type { Call } from '../kernel/types.js'
import { makeDirectory, makeHardLink, makeSymlink, removeDirectory, renamePath, unlinkFile } from '../kernel/vfs/names.js'
import { Brought } from '../kernel/vfs/made/brought.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined

afterEach(async () => {
  vi.unstubAllGlobals()
  await disk?.cleanup()
  disk = undefined
  vi.resetModules()
})

const noCall = undefined as unknown as Call
const READ = 2n

/** A file system over a new folder, with every orivon.fs call and every call on a handle counted by name. */
async function counted (): Promise<{ vfs: Vfs, calls: string[], disk: RealDiskFs }> {
  const made = await createRealDiskFs()
  disk = made
  const calls: string[] = []
  const counting = <T extends object>(target: T, prefix: string): T => new Proxy(target, {
    get: (object, name) => {
      const member = Reflect.get(object, name) as unknown
      if (typeof member !== 'function') return member
      return async (...args: unknown[]) => {
        calls.push(`${prefix}${String(name)}`)
        const result = await (member as (...a: unknown[]) => unknown).apply(object, args)
        return prefix === '' && name === 'open' ? counting(result as object, 'handle.') : result
      }
    }
  })
  return { vfs: new Vfs(counting(made.orivon.fs, '')), calls, disk: made }
}

const open = async (vfs: Vfs, path: string, oflags = 0, rights = READ): ReturnType<typeof openPath> =>
  await openPath(vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags: 0 })

describe('the calls a file costs', () => {
  // The stand-in disk is the host's, which opens a file by other calls on Windows and macOS.
  it.skipIf(process.platform !== 'linux')('opens, stats, reads and closes a file in four', async () => {
    const { vfs, calls, disk } = await counted()
    await writeFile(join(disk.root, 'main.c'), 'int main;')
    await open(vfs, 'main.c').then(async (file) => { await file.release() })
    // The first open of a name marks it for a listing of the root, behind the call. A name is marked once, so no
    // later open writes it.
    await rootMarksWritten()
    calls.length = 0
    const file = await open(vfs, 'main.c')
    await file.stat(noCall)
    expect(new TextDecoder().decode(await file.read(noCall, 100))).toBe('int main;')
    await file.release()
    expect(calls).toEqual(['open', 'handle.read', 'handle.stat', 'handle.close'])
  })

  // Where the disk may take two names for one, the mark is claimed by an open before it is written (fs/cased-fs.ts).
  it.each([['Linux', 'Linux x86_64', []], ['Windows', 'Win32', ['open']]] as const)('learns in one that a file is not there, and creates one in one and its mark, on %s', async (system, platform, claim) => {
    vi.stubGlobal('navigator', { platform, locks: navigator.locks })
    const { vfs, calls, disk } = await counted()
    await mkdir(join(disk.root, 'include'))
    // Names of each system's own: a name is marked once.
    await open(vfs, `warm-${system}`, Oflags.CREAT | Oflags.EXCL, 64n).then(async (file) => { await file.release() })
    // The first one in a folder may take a second on Windows, to tell a folder on the way from a file.
    await expect(open(vfs, 'include/other.h')).rejects.toThrow()
    calls.length = 0
    await expect(open(vfs, 'include/absent.h')).rejects.toThrow()
    expect(calls).toEqual(['open'])
    calls.length = 0
    await (await open(vfs, `${system}.o`, Oflags.CREAT | Oflags.TRUNC, 64n)).release()
    // The second and what follows it keep the name for a listing of the root, which orivon.fs does not give. The last looks for a
    // link another program made at the name that was just emptied.
    expect(calls.filter((name) => !name.startsWith('handle.'))).toEqual(['open', 'mkdir', ...claim, 'writeFile', 'readdir'])
  })

  it('empties a file that holds bytes without a look through the links, and lists them for one that may be a link by now', async () => {
    const { vfs, calls } = await counted()
    const put = async (text: string): Promise<void> => {
      const file = await open(vfs, 'out.txt', Oflags.CREAT | Oflags.TRUNC, 64n)
      if (text !== '') await file.write(undefined as unknown as Call, new TextEncoder().encode(text))
      await file.release()
    }
    await put('first')
    calls.length = 0
    await put('')
    expect(calls).not.toContain('readdir')
    calls.length = 0
    await put('third')
    expect(calls).toContain('readdir')
  })
})

describe('a file the program brought below /usr', () => {
  it('keeps its name and its place, also where the site\'s folder has the folders above it', async () => {
    const { vfs, disk } = await counted()
    const tool = '/usr/bin/tool'
    vfs.brought = new Brought([{ path: tool, bytes: new Uint8Array([1]) }, { path: '/usr/bin/kit/data', bytes: new Uint8Array([2]) }])
    await mkdir(join(disk.root, 'usr/bin'), { recursive: true })
    await writeFile(join(disk.root, 'other'), 'another program')
    await expect(renamePath(vfs, noCall, '/', '/orivon/app/other', '/', tool)).rejects.toMatchObject({ errno: E.ACCES })
    await expect(renamePath(vfs, noCall, '/', tool, '/', '/orivon/app/mine')).rejects.toMatchObject({ errno: E.ACCES })
    await expect(makeSymlink(vfs, noCall, '/orivon/app/other', '/', tool)).rejects.toMatchObject({ errno: E.EXIST })
    await expect(makeHardLink(vfs, noCall, '/', '/orivon/app/other', false, '/', tool)).rejects.toMatchObject({ errno: E.EXIST })
    await expect(makeHardLink(vfs, noCall, '/', tool, false, '/', '/orivon/app/mine')).rejects.toMatchObject({ errno: E.XDEV })
    await expect(makeDirectory(vfs, noCall, '/', tool)).rejects.toMatchObject({ errno: E.EXIST })
    await expect(removeDirectory(vfs, noCall, '/', '/usr/bin/kit')).rejects.toMatchObject({ errno: E.NOTEMPTY })
    await expect(unlinkFile(vfs, noCall, '/', tool)).rejects.toMatchObject({ errno: E.ACCES })
    expect(await readdir(join(disk.root, 'usr/bin'))).toEqual([])
    // Beside them the folder is the site's own, as before.
    await renamePath(vfs, noCall, '/', '/orivon/app/other', '/', '/usr/bin/other')
    // One the program brought is there, and becomes the site's too when something is made in it.
    await expect(makeDirectory(vfs, noCall, '/', '/usr/bin/kit')).rejects.toMatchObject({ errno: E.EXIST })
    await makeDirectory(vfs, noCall, '/', '/usr/bin/kit/own')
    await expect(makeSymlink(vfs, noCall, '/orivon/app/other', '/', '/usr/bin/kit/data')).rejects.toMatchObject({ errno: E.EXIST })
    expect(await readdir(join(disk.root, 'usr/bin'))).toEqual(['kit', 'other'])
    expect(await readdir(join(disk.root, 'usr/bin/kit'))).toEqual(['own'])
  })
})

describe('a device, or a descriptor by its path', () => {
  it('waits for nothing of the site, whose links are not on the way to one', async () => {
    const asked: string[] = []
    const never = new Proxy({}, { get: (_, name) => async () => { asked.push(String(name)); await new Promise(() => {}) } }) as RealDiskFs['orivon']['fs']
    const vfs = new Vfs(never)
    for (const path of ['/dev/null', '/dev/urandom']) expect((await vfs.resolve('/', path, true, undefined)).path).toBe(path)
    expect((await vfs.resolve('/', '/dev/fd/5', true, undefined)).path).toBe('/proc/self/fd/5')
    await (await open(vfs, '/dev/null')).release()
    expect(asked).toEqual([])
  })
})

describe('an exclusive create', () => {
  it('is one call where the name is new, and is refused where a link has it', async () => {
    const { vfs, calls } = await counted()
    await open(vfs, 'warm', Oflags.CREAT | Oflags.EXCL, 64n).then(async (file) => { await file.release() })
    await makeSymlink(vfs, undefined, 'nowhere', '/', 'link')
    calls.length = 0
    await (await open(vfs, 'fresh', Oflags.CREAT | Oflags.EXCL, 64n)).release()
    expect(calls.filter((name) => name === 'stat')).toEqual([])
    await expect(open(vfs, 'link', Oflags.CREAT | Oflags.EXCL, 64n)).rejects.toMatchObject({ code: 'exists' })
  })
})

describe('the links of the site', () => {
  it('follows one another part of the site made, as a file and as a folder on the way', async () => {
    const { vfs, disk } = await counted()
    const made = await createRealDiskFs(disk.root)
    await made.orivon.fs.mkdir(LINK_DIR)
    await made.orivon.fs.mkdir('real')
    await made.orivon.fs.writeFile('real/f', new TextEncoder().encode('through'))
    // A first path reads the links, before the ones below exist.
    await vfs.stat('/', 'real/f', true, undefined)
    for (const [key, target] of [['to-file', 'real/f'], ['to-folder', '/orivon/app/real']] as const) {
      await made.orivon.fs.writeFile(`${LINK_DIR}/${entryNameFor(key)}`, encodeEntry({ path: key, target }))
      await made.orivon.fs.writeFile(key, new Uint8Array())
    }
    expect((await vfs.stat('/', 'to-folder/f', true, undefined)).size).toBe(7n)
    expect((await vfs.stat('/', 'to-file', true, undefined)).size).toBe(7n)
    expect((await vfs.stat('/', 'to-file', false, undefined)).filetype).toBe(7)
  })
})
