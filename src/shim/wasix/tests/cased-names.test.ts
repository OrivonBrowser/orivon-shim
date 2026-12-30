// The files of a WASIX program on a disk that takes `A` for `a`, through the kernel's own file system: two names are two
// files, a site's shipped files among them, and a name too long is refused as Linux refuses it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Disk, foldingDisk, type FoldingDisk } from '../../tests/support/folding-disk.js'
import type { Serves, StoreFs } from '../../fs/link-store.js'
import { servedFilesFs } from '../../worker/served-files-fs.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call, OpenFile } from '../kernel/types.js'
import { errnoIn, errnoOf, type ErrnoName } from '../kernel/vfs/errno.js'
import { makeDirectory, removeDirectory, renamePath, unlinkFile } from '../kernel/vfs/names.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

const noCall = undefined as unknown as Call
const READ = 2n
const WRITE = 64n

let disk: FoldingDisk
let vfs: Vfs
afterEach(() => { vfs.release(); vi.unstubAllGlobals(); disk.remove() })

function start (kind: Disk, over: (fs: StoreFs) => StoreFs = (fs) => fs): void {
  disk = foldingDisk(kind)
  vi.stubGlobal('navigator', { platform: kind === 'windows' ? 'Win32' : 'MacIntel', locks: navigator.locks })
  vfs = new Vfs(over(disk.orivon.fs))
}

const open = async (path: string, oflags = 0, rights = READ): Promise<OpenFile> =>
  await openPath(vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags: 0 })
const put = async (path: string, content: string, oflags = Oflags.CREAT | Oflags.TRUNC): Promise<void> => {
  const file = await open(path, oflags, WRITE)
  await file.write(noCall, new TextEncoder().encode(content))
  await file.release()
}
const read = async (path: string): Promise<string> => {
  const file = await open(path)
  const content = new TextDecoder().decode(await file.read(noCall, 100))
  await file.release()
  return content
}
const names = async (path: string): Promise<string[]> => [...await vfs.fs.readdir(path)].sort()
const refusal = (name: ErrnoName) => (error: unknown): boolean => errnoIn(error) === errnoOf(name)

describe.each(['windows', 'macos'] as const)('a program on a disk of %s', (kind) => {
  it('writes, reads, renames and removes two names as two files', async () => {
    start(kind)
    await makeDirectory(vfs, undefined, '/', '/d')
    await makeDirectory(vfs, undefined, '/', '/d/Dir')
    await makeDirectory(vfs, undefined, '/', '/d/dir')
    await expect(makeDirectory(vfs, undefined, '/', '/d/dir')).rejects.toSatisfy(refusal('EEXIST'))
    await put('/d/A', 'upper')
    await expect(open('/d/a')).rejects.toSatisfy(refusal('ENOENT'))
    await put('/d/a', 'lower')
    await expect(open('/d/a', Oflags.CREAT | Oflags.EXCL, WRITE)).rejects.toSatisfy(refusal('EEXIST'))
    expect([await read('/d/A'), await read('/d/a')]).toEqual(['upper', 'lower'])
    expect(await names('d')).toEqual(['A', 'Dir', 'a', 'dir'])
    await renamePath(vfs, undefined, '/', '/d/a', '/', '/d/A')
    expect([await names('d'), await read('/d/A')]).toEqual([['A', 'Dir', 'dir'], 'lower'])
    await renamePath(vfs, undefined, '/', '/d/A', '/', '/d/a')
    expect(await names('d')).toEqual(['Dir', 'a', 'dir'])
    await unlinkFile(vfs, undefined, '/', '/d/a')
    await expect(removeDirectory(vfs, undefined, '/', '/d/DIR')).rejects.toSatisfy(refusal('ENOENT'))
    await removeDirectory(vfs, undefined, '/', '/d/Dir')
    expect(await names('d')).toEqual(['dir'])
  })

  it('a name of more than 255 bytes is ENAMETOOLONG, and one in no folder ENOENT', async () => {
    start(kind)
    await makeDirectory(vfs, undefined, '/', '/d')
    for (const long of ['n'.repeat(256), '\u00e9'.repeat(128)]) {
      await expect(open(`/d/${long}`)).rejects.toSatisfy(refusal('ENAMETOOLONG'))
      await expect(open(`/d/${long}`, Oflags.CREAT, WRITE)).rejects.toSatisfy(refusal('ENAMETOOLONG'))
      await expect(open(`/none/${long}`)).rejects.toSatisfy(refusal('ENOENT'))
    }
    await put(`/d/${'n'.repeat(255)}`, 'x')
  })

  it('a file the site ships and one a program makes beside it in another case', async () => {
    const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
    start(kind, (fs) => servedFilesFs(fs, [{ path: 'pkg/README.md', bytes: bytes('shipped') }, { path: 'pkg/Lib/x', bytes: bytes('x') }, { path: 'pkg/a', bytes: bytes('a') }, { path: 'pkg/A', bytes: bytes('A') }], '.'))
    // The app has made the folder itself, as a program that installs into it does.
    await disk.orivon.fs.mkdir('pkg')
    expect([await read('/pkg/a'), await read('/pkg/A')]).toEqual(['a', 'A'])
    await expect(open('/pkg/readme.md')).rejects.toSatisfy(refusal('ENOENT'))
    await put('/pkg/readme.md', 'made')
    expect(vfs.absent('pkg/readme.md')).toBe(false)
    expect(vfs.glance('/', '/pkg/readme.md', noCall)).not.toBeNull()
    await makeDirectory(vfs, undefined, '/', '/pkg/lib')
    await put('/pkg/lib/x', 'made too')
    expect([await read('/pkg/README.md'), await read('/pkg/readme.md'), await read('/pkg/Lib/x'), await read('/pkg/lib/x')]).toEqual(['shipped', 'made', 'x', 'made too'])
    expect(await names('pkg')).toEqual(['A', 'Lib', 'README.md', 'a', 'lib', 'readme.md'])
  })

  it('a look answered without a call finds what is in a folder kept apart from one the site ships', async () => {
    let shipped!: StoreFs & Serves
    start(kind, (fs) => (shipped = servedFilesFs(fs, [{ path: 'pkg/Lib/x', bytes: new TextEncoder().encode('x') }], '.')))
    await disk.orivon.fs.mkdir('pkg')
    await makeDirectory(vfs, undefined, '/', '/pkg/lib')
    await put('/pkg/lib/y', 'made')
    // The folder above is listed for a name it has not, and so is known to have no plain `lib`, once what was made is heard of.
    await vi.waitFor(async () => {
      await expect(shipped.stat('pkg/none')).rejects.toSatisfy(refusal('ENOENT'))
      expect(shipped.glance?.('pkg/none')).toBeNull()
    })
    expect(shipped.glance?.('pkg/lib/y')).not.toBeNull()
    expect(vfs.glance('/', '/pkg/lib/y', noCall)).not.toBeNull()
    expect(await read('/pkg/lib/y')).toBe('made')
  })
})
