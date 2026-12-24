// `shell.trashItem` of what is in a picked folder, composed from the real parts over the shim's own `fs` and a real
// temporary folder for the site's files. The pick is either a real folder on disk (`support/disk-handles.ts`) or the
// in-memory one. What is judged: the original is deleted only once the trash holds a whole, checked copy of it.

import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { lstat, mkdir, open, mkdtemp, readFile, rm, rmdir, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../contracts/capability-api.js'
import type { DirectoryHandle, FileHandle } from '../../contracts/handles.js'
import { createFakeDirectoryHandle } from '../../shim/tests/support/fake-directory-handle.js'
import { createRealDiskFs, type RealDiskFs } from '../../shim/tests/support/real-disk-fs.js'
import { directoryHandle } from './support/disk-handles.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

let disk: RealDiskFs
let theirs: string

beforeEach(async () => {
  disk = await createRealDiskFs()
  theirs = await mkdtemp(join(tmpdir(), 'orivon-shim-picked-'))
})

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk.cleanup()
  await rm(theirs, { recursive: true, force: true })
})

/** The realm's `electron` with the shim's `fs` as the runtime's own. */
async function load () {
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
  const { realPage } = await import('./support/real-page.js')
  const picks = await import('../picked-paths.js')
  const fs = await import('../../shim/fs/fs.js')
  const page = realPage()
  page.runtime.define('fs', fs)
  ;(page.global as { __orivonElectron?: unknown }).__orivonElectron = { runtime: page.runtime }
  const home = (page.electron.app as { getPath: (name: string) => string }).getPath('home')
  const shell = page.electron.shell as { trashItem: (path: string) => Promise<void> }
  const pick = (handle: DirectoryHandle = directoryHandle(theirs)) => picks.registerPickedDirectory(handle)
  return { shell, pick, fs, trash: `${home}/.local/share/Trash` }
}

type Loaded = Awaited<ReturnType<typeof load>>

async function put (path: string, text = 'data'): Promise<void> {
  await mkdir(join(theirs, path, '..'), { recursive: true })
  await writeFile(join(theirs, path), text)
}

const there = async (path: string): Promise<boolean> => await lstat(join(theirs, path)).then(() => true, () => false)
const theirText = async (path: string): Promise<string> => await readFile(join(theirs, path), 'utf8')

const rejection = async (promise: Promise<unknown>): Promise<Error> => {
  try { await promise } catch (error) { return error as Error }
  throw new Error('expected a rejection')
}

const entries = async ({ fs, trash }: Loaded, kind: 'files' | 'info'): Promise<string[]> =>
  await fs.promises.readdir(`${trash}/${kind}`).then((names) => (names as string[]).sort(), () => [])

const held = async ({ fs, trash }: Loaded, path: string): Promise<string> => await fs.promises.readFile(`${trash}/files/${path}`, 'utf8') as string

describe('shell.trashItem of what is in a picked folder', () => {
  it('copies a file into the site\'s trash with its path, then deletes the original', async () => {
    await put('docs/note.txt', 'words')
    await put('keep.txt')
    const page = await load()
    const root = page.pick()
    await expect(page.shell.trashItem(`${root}/docs/note.txt`)).resolves.toBeUndefined()
    expect(await there('docs/note.txt')).toBe(false)
    expect(await there('docs')).toBe(true)
    expect(await theirText('keep.txt')).toBe('data')
    expect(await held(page, 'note.txt')).toBe('words')
    const info = await page.fs.promises.readFile(`${page.trash}/info/note.txt.trashinfo`, 'utf8') as string
    expect(info).toContain(`Path=${root}/docs/note.txt\n`)
    expect(info).not.toContain('X-Unfinished')
  })

  it('takes a folder with everything below it, empty folders and empty files among it', async () => {
    await put('season/one.mp4', 'one')
    await put('season/more/two.mp4', 'two')
    await put('season/nothing', '')
    await mkdir(join(theirs, 'season/empty'))
    const page = await load()
    await page.shell.trashItem(`${page.pick()}/season`)
    expect(await there('season')).toBe(false)
    expect([await held(page, 'season/one.mp4'), await held(page, 'season/more/two.mp4'), await held(page, 'season/nothing')]).toEqual(['one', 'two', ''])
    expect((await page.fs.promises.stat(`${page.trash}/files/season/empty`)).isDirectory()).toBe(true)
  })

  it('rejects for the picked folder itself, and for a path with nothing there', async () => {
    await put('a.txt')
    const page = await load()
    const root = page.pick()
    expect((await rejection(page.shell.trashItem(root))).message).toBe(
      `Failed to move item to trash: ${root} is the picked folder itself, which cannot be removed: only what is in it`)
    expect((await rejection(page.shell.trashItem(`${root}/gone.txt`))).message).toMatch(/^Failed to move item to trash: ENOENT/)
    expect(await theirText('a.txt')).toBe('data')
    expect(await entries(page, 'files')).toEqual([])
    expect(await entries(page, 'info')).toEqual([])
  })
})

/** The folder as the browser hands it over: a path whose real place is outside it is denied. */
function confined (): DirectoryHandle {
  const handle = directoryHandle(theirs)
  const root = realpathSync(theirs)
  return {
    ...handle,
    stat: async (path?: string) => {
      const real = realpathSync(join(theirs, path ?? ''))
      if (real !== root && !real.startsWith(root + sep)) throw Object.assign(new Error('the path is outside the picked folder'), { code: 'denied' })
      return await handle.stat(path)
    }
  } as DirectoryHandle
}

/** Rejects, and leaves the pick and the trash as they were. */
async function refused (page: Loaded, path: string, message: RegExp): Promise<void> {
  const error = await rejection(page.shell.trashItem(path))
  expect(error.message).toMatch(/^Failed to move item to trash: /)
  expect(error.message).toMatch(message)
  expect(await entries(page, 'files')).toEqual([])
  expect(await entries(page, 'info')).toEqual([])
}

const failure = (platformCode: string): Error => Object.assign(new Error('the filesystem operation failed'), { code: 'internal', platformCode })

/** Every file of the site's own folder opened from now on goes through `change`. */
function onSiteFiles (change: (file: FileHandle, path: string, flags: string) => FileHandle): void {
  const fs = disk.orivon.fs
  const open = fs.open
  fs.open = async (path, flags) => change(await open(path, flags), path, String(flags))
}

// Links and pipes are made as Linux and macOS make them.
const POSIX = process.platform !== 'win32'

describe('what cannot be copied faithfully is refused before anything is deleted', () => {
  it.skipIf(!POSIX)('refuses a folder holding a link that leads out of the pick, or nowhere', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'orivon-shim-outside-'))
    await writeFile(join(outside, 'secret'), 'secret')
    await put('a/one.txt')
    await put('b/one.txt')
    await symlink(join(outside, 'secret'), join(theirs, 'a/out'))
    await symlink(join(theirs, 'missing'), join(theirs, 'b/nowhere'))
    const page = await load()
    const root = page.pick(confined())
    await refused(page, `${root}/a`, /a\/out cannot be read/)
    await refused(page, `${root}/b`, /b\/nowhere cannot be read/)
    expect([await there('a/one.txt'), await there('a/out'), await there('b/one.txt')]).toEqual([true, true, true])
    await rm(outside, { recursive: true })
  })

  it.skipIf(!POSIX)('refuses what is neither a file nor a folder', async () => {
    await put('a/one.txt')
    execFileSync('mkfifo', [join(theirs, 'a/pipe')])
    const page = await load()
    await refused(page, `${page.pick()}/a`, /a\/pipe is neither a file nor a folder/)
    expect(await there('a/one.txt')).toBe(true)
  })

  it.skipIf(!POSIX)('stops at a link that points back up, which would make a tree with no end', async () => {
    await put('a/one.txt')
    await symlink('..', join(theirs, 'a/up'))
    const page = await load()
    await refused(page, `${page.pick()}/a`, /too deep/)
    expect(await there('a/one.txt')).toBe(true)
  })

  it.each(['ELOOP', 'ENAMETOOLONG'])('calls a path the system gives up on with %s too deep', async (code) => {
    await put('a/one.txt')
    const page = await load()
    const handle = directoryHandle(theirs)
    const root = page.pick({
      ...handle,
      stat: async (path?: string) => { if (path === 'a/one.txt') throw failure(code); return await handle.stat(path) }
    } as DirectoryHandle)
    await refused(page, `${root}/a`, /a\/one\.txt is nested too deep to copy/)
    expect(await there('a/one.txt')).toBe(true)
  })

  it.skipIf(!POSIX)('copies a link that stays inside the pick as what it points at, and removes the link alone', async () => {
    await put('elsewhere/kept.txt', 'kept')
    await put('a/one.txt', 'one')
    await symlink(join(theirs, 'elsewhere'), join(theirs, 'a/to-folder'))
    await symlink(join(theirs, 'elsewhere/kept.txt'), join(theirs, 'a/to-file'))
    await symlink(join(theirs, 'a/one.txt'), join(theirs, 'a/zz-to-sibling'))
    const page = await load()
    await page.shell.trashItem(`${page.pick()}/a`)
    expect(await there('a')).toBe(false)
    expect(await theirText('elsewhere/kept.txt')).toBe('kept')
    expect([await held(page, 'a/to-folder/kept.txt'), await held(page, 'a/to-file'), await held(page, 'a/zz-to-sibling')]).toEqual(['kept', 'kept', 'one'])
  })

  it.each([
    ['is written to', async () => { await writeFile(join(theirs, 'a.bin'), 'longer than it was') }],
    ['keeps its size and date but not its bytes', async () => {
      const { mtime, atime } = await lstat(join(theirs, 'a.bin'))
      await writeFile(join(theirs, 'a.bin'), 'WORDS')
      await utimes(join(theirs, 'a.bin'), atime, mtime)
    }]
  ])('refuses a file that %s while it is copied', async (_case, change) => {
    await put('a.bin', 'words')
    const page = await load()
    const handle = directoryHandle(theirs)
    let reads = 0
    const root = page.pick({
      ...handle,
      open: async (path: string, flags: string) => {
        const file = await handle.open(path, flags)
        return { ...file, read: async (opts) => { const bytes = await file.read(opts); if (++reads === 1) await change(); return bytes } }
      }
    } as DirectoryHandle)
    await refused(page, `${root}/a.bin`, /a\.bin (changed while|does not read back)|the copy of a\.bin/)
    expect(await there('a.bin')).toBe(true)
  })

  it('refuses, and deletes nothing, when something appears in the folder while it is copied', async () => {
    await put('a/one.txt')
    const page = await load()
    const handle = directoryHandle(theirs)
    const root = page.pick({
      ...handle,
      open: async (path: string, flags: string) => { await put('a/late.txt', 'late'); return await handle.open(path, flags) }
    } as DirectoryHandle)
    await refused(page, `${root}/a`, /a changed while it was being copied/)
    expect([await there('a/one.txt'), await there('a/late.txt')]).toEqual([true, true])
  })
})

describe('a copy that does not fit in the site\'s space', () => {
  it('is cleared away, and the original stays', async () => {
    await put('a/one.txt', 'one')
    await put('a/two.txt', 'two')
    const page = await load()
    let copies = 0
    onSiteFiles((file, path) => {
      if (!path.includes('Trash/files/') || ++copies < 3) return file
      return { ...file, write: async () => { throw failure('ENOSPC') } }
    })
    await refused(page, `${page.pick()}/a`, /ENOSPC/)
    expect([await theirText('a/one.txt'), await theirText('a/two.txt')]).toEqual(['one', 'two'])
  })
})

describe('two deletions of one name, and the clean-up of old entries', () => {
  it('keep every entry whole: two picked files, one of the site\'s own, and an unclaimed file in the trash', async () => {
    await put('one/n.txt', 'first')
    await put('two/n.txt', 'second')
    const page = await load()
    await page.fs.promises.mkdir(`${page.trash}/files`, { recursive: true })
    await page.fs.promises.mkdir(`${page.trash}/info`, { recursive: true })
    await page.fs.promises.writeFile(`${page.trash}/files/old`, 'o')
    await page.fs.promises.writeFile(`${page.trash}/info/old.trashinfo`, '[Trash Info]\nDeletionDate=2000-01-01T00:00:00\n')
    // A file with no info beside it: its name is not taken over.
    await page.fs.promises.writeFile(`${page.trash}/files/n.txt`, 'left over')
    await page.fs.promises.mkdir('mine', { recursive: true })
    await page.fs.promises.writeFile('mine/m.txt', 'mine')
    const root = page.pick()
    await Promise.all([
      page.shell.trashItem(`${root}/one/n.txt`), page.shell.trashItem(`${root}/two/n.txt`), page.shell.trashItem('/orivon/app/mine/m.txt')
    ])
    expect(await entries(page, 'files')).toEqual(['m.txt', 'n.txt', 'n.txt.2', 'n.txt.3'])
    expect(await entries(page, 'info')).toEqual(['m.txt.trashinfo', 'n.txt.2.trashinfo', 'n.txt.3.trashinfo'])
    expect(await held(page, 'n.txt')).toBe('left over')
    expect([await held(page, 'n.txt.2'), await held(page, 'n.txt.3')].sort()).toEqual(['first', 'second'])
    expect([await there('one/n.txt'), await there('two/n.txt')]).toEqual([false, false])
  })

  it('give two folders of one name their own entries, never one merged folder', async () => {
    await put('one/d/a.txt', 'a')
    await put('two/d/b.txt', 'b')
    const page = await load()
    const root = page.pick()
    await Promise.all([page.shell.trashItem(`${root}/one/d`), page.shell.trashItem(`${root}/two/d`)])
    expect(await entries(page, 'files')).toEqual(['d', 'd.2'])
    const names = await Promise.all(['d', 'd.2'].map(async (name) => await page.fs.promises.readdir(`${page.trash}/files/${name}`)))
    expect(names.flat().sort()).toEqual(['a.txt', 'b.txt'])
  })

  it('leave a whole copy when the same file is deleted twice at once', async () => {
    await put('n.txt', 'only')
    const page = await load()
    const root = page.pick()
    const results = await Promise.allSettled([page.shell.trashItem(`${root}/n.txt`), page.shell.trashItem(`${root}/n.txt`)])
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true)
    const copies = await Promise.all((await entries(page, 'files')).map(async (name) => await held(page, name)))
    expect(copies.length).toBeGreaterThan(0)
    expect(copies.every((text) => text === 'only')).toBe(true)
  })
})

const inCopy = (path: string): boolean => path.includes('Trash/files/')

/** The pick's folder, whose `rm` of the path `failing` accepts is refused with `code`. */
function refusingRm (failing: (path: string) => boolean, code: string): DirectoryHandle {
  const handle = directoryHandle(theirs)
  return { ...handle, rm: async (path, opts) => { if (failing(path)) throw failure(code); await handle.rm(path, opts) } } as DirectoryHandle
}

describe('a failure before the deletion', () => {
  it.each<[string, RegExp, (file: FileHandle, path: string, flags: string) => FileHandle]>([
    ['the copy cannot be written', /EIO/, (file, path) => inCopy(path) ? { ...file, write: async () => { throw failure('EIO') } } : file],
    ['the copy cannot be flushed', /EIO/, (file, path) => inCopy(path) ? { ...file, sync: async () => { throw failure('EIO') } } : file],
    ['the copy reads back with another byte', /does not read back/, (file, path, flags) => inCopy(path) && flags === 'r'
      ? { ...file, read: async (opts) => (await file.read(opts)).map((byte, at) => at === 0 ? byte ^ 1 : byte) }
      : file],
    ['the copy is shorter than the original', /not the size/, (file, path, flags) => inCopy(path) && flags === 'r'
      ? { ...file, stat: async () => ({ ...await file.stat(), size: 1 }) }
      : file],
    ['the info file cannot be written', /EIO/, (file, path, flags) => path.includes('Trash/info/') && flags === 'w'
      ? { ...file, write: async () => { throw failure('EIO') } }
      : file]
  ])('where %s leaves the original whole and the trash empty', async (_case, message, change) => {
    await put('a/one.txt', 'one')
    await put('a/deeper/two.txt', 'two')
    const page = await load()
    onSiteFiles(change)
    await refused(page, `${page.pick()}/a`, message)
    expect([await theirText('a/one.txt'), await theirText('a/deeper/two.txt')]).toEqual(['one', 'two'])
  })

  it('leaves a copy that could not be cleared away marked as unfinished', async () => {
    await put('n.txt', 'words')
    const page = await load()
    onSiteFiles((file, path) => inCopy(path) ? { ...file, sync: async () => { throw failure('EIO') } } : file)
    disk.orivon.fs.rm = async () => { throw failure('EIO') }
    await rejection(page.shell.trashItem(`${page.pick()}/n.txt`))
    expect(await page.fs.promises.readFile(`${page.trash}/info/n.txt.trashinfo`, 'utf8')).toContain('X-Unfinished=true')
    expect(await theirText('n.txt')).toBe('words')
  })
})

describe('a failure once the deletion began keeps the whole copy', () => {
  const copied = async (page: Loaded): Promise<string[]> => [await held(page, 'a/one.txt'), await held(page, 'a/two.txt'), await held(page, 'a/z/three.txt')]

  async function three (): Promise<void> {
    await put('a/one.txt', 'one')
    await put('a/two.txt', 'two')
    await put('a/z/three.txt', 'three')
  }

  it('names what is left of a folder', async () => {
    await three()
    const page = await load()
    const root = page.pick(refusingRm((path) => path === 'a/two.txt', 'EACCES'))
    const error = await rejection(page.shell.trashItem(`${root}/a`))
    expect(error.message).toMatch(/^Failed to move item to trash: not all of it could be deleted \(EACCES/)
    expect(error.message).toContain('still there: a/two.txt, a/z/three.txt. A whole copy is in the trash at ')
    expect([await there('a/one.txt'), await there('a/two.txt'), await there('a/z/three.txt')]).toEqual([false, true, true])
    expect(await copied(page)).toEqual(['one', 'two', 'three'])
    expect(await entries(page, 'info')).toEqual(['a.trashinfo'])
  })

  it('keeps the copy of a file whose own removal fails', async () => {
    await put('n.txt', 'words')
    const page = await load()
    const root = page.pick(refusingRm(() => true, 'EACCES'))
    expect((await rejection(page.shell.trashItem(`${root}/n.txt`))).message).toContain('still there: n.txt')
    expect([await theirText('n.txt'), await held(page, 'n.txt')]).toEqual(['words', 'words'])
  })

  it('does not go into a folder whose removal is refused for any reason but its being one', async () => {
    await three()
    const page = await load()
    const root = page.pick(refusingRm((path) => path === 'a', 'EPERM'))
    await rejection(page.shell.trashItem(`${root}/a`))
    expect([await there('a/one.txt'), await there('a/z/three.txt')]).toEqual([true, true])
    expect(await copied(page)).toEqual(['one', 'two', 'three'])
  })

  it('keeps a file that appears in the folder while it is deleted, and one that changes', async () => {
    await three()
    const page = await load()
    const handle = directoryHandle(theirs)
    const root = page.pick({
      ...handle,
      rm: async (path, opts) => { if (path === 'a/one.txt') await put('a/z/late.txt', 'late'); await handle.rm(path, opts) }
    } as DirectoryHandle)
    expect((await rejection(page.shell.trashItem(`${root}/a`))).message).toContain('a/z/late.txt was not copied')
    expect(await theirText('a/z/late.txt')).toBe('late')
    expect(await copied(page)).toEqual(['one', 'two', 'three'])

    await put('b/one.txt', 'one')
    await put('b/two.txt', 'two')
    const other = page.pick({
      ...handle,
      rm: async (path, opts) => { if (path === 'b/one.txt') await put('b/two.txt', 'written since'); await handle.rm(path, opts) }
    } as DirectoryHandle)
    expect((await rejection(page.shell.trashItem(`${other}/b`))).message).toContain('b/two.txt changed')
    expect(await theirText('b/two.txt')).toBe('written since')
  })
})

describe('where the pick has rmdir', () => {
  const withRmdir = (before: (path: string) => Promise<void> = async () => {}): DirectoryHandle => {
    const handle = directoryHandle(theirs)
    return { ...handle, rmdir: async (path) => { await before(path); await rmdir(join(theirs, path)) } } as DirectoryHandle
  }

  it('ends a folder with it, so a file made as it goes is kept', async () => {
    await put('a/one.txt', 'one')
    const page = await load()
    const root = page.pick(withRmdir(async (path) => { if (path === 'a') await put('a/late.txt', 'late') }))
    const error = await rejection(page.shell.trashItem(`${root}/a`))
    expect(error.message).toMatch(/^Failed to move item to trash: not all of it could be deleted/)
    expect(await theirText('a/late.txt')).toBe('late')
    expect(await held(page, 'a/one.txt')).toBe('one')
  })

  it('takes the whole folder', async () => {
    await put('a/b/one.txt', 'one')
    const page = await load()
    await page.shell.trashItem(`${page.pick(withRmdir())}/a`)
    expect(await there('a')).toBe(false)
  })

  it('removes as before where the call has no method, as inside a Worker of an older browser', async () => {
    await put('a/one.txt', 'one')
    const page = await load()
    const handle = directoryHandle(theirs)
    const root = page.pick({ ...handle, rmdir: async () => { throw new Error('the page has no method rmdir') } } as DirectoryHandle)
    await page.shell.trashItem(`${root}/a`)
    expect(await there('a')).toBe(false)
  })
})

describe('the site\'s call budget', () => {
  it('is waited for: calls the browser refuses as too frequent are asked again', async () => {
    await put('a/one.txt', 'one')
    await put('a/deeper/two.txt', 'two')
    const page = await load()
    const folder = directoryHandle(theirs)
    const asked = new Set<string>()
    let refusals = 0
    // Every call is refused the first time it is made.
    const busy = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
      if (!asked.has(key)) {
        asked.add(key)
        refusals++
        throw Object.assign(new Error('this origin is calling too frequently; wait and retry'), { code: 'limit' })
      }
      return await run()
    }
    const root = page.pick({
      ...folder,
      stat: async (path?: string) => await busy(`stat ${String(path)}`, async () => await folder.stat(path)),
      readdir: async (path?: string) => await busy(`readdir ${String(path)}`, async () => await folder.readdir(path)),
      rm: async (path, opts) => { await busy(`rm ${path} ${String(opts?.recursive)}`, async () => { await folder.rm(path, opts) }) },
      open: async (path: string, flags: string) => await busy(`open ${path}`, async () => await folder.open(path, flags))
    } as DirectoryHandle)
    await page.shell.trashItem(`${root}/a`)
    expect(refusals).toBeGreaterThan(5)
    expect(await there('a')).toBe(false)
    expect([await held(page, 'a/one.txt'), await held(page, 'a/deeper/two.txt')]).toEqual(['one', 'two'])
  })
})

describe('a large file', () => {
  it('goes through whole, never more than 1 MiB of it read at once', async () => {
    const size = 200 * 1024 * 1024
    const marks = [0, 1024 * 1024 - 1, 1024 * 1024, size / 2, size - 1]
    await put('big.bin', '')
    await truncate(join(theirs, 'big.bin'), size)
    const file = await open(join(theirs, 'big.bin'), 'r+')
    for (const at of marks) await file.write(Uint8Array.of(7), 0, 1, at)
    await file.close()
    const page = await load()
    let largest = 0
    let read = 0
    const counted = (handle: FileHandle): FileHandle => ({
      ...handle,
      read: async (opts) => { largest = Math.max(largest, opts.length); read += opts.length; return await handle.read(opts) }
    })
    onSiteFiles(counted)
    const folder = directoryHandle(theirs)
    await page.shell.trashItem(`${page.pick({ ...folder, open: async (path: string, flags: string) => counted(await folder.open(path, flags)) } as DirectoryHandle)}/big.bin`)
    expect(largest).toBe(1024 * 1024)
    // The original twice (to copy, then to compare) and the copy once.
    expect(read).toBe(3 * size)
    expect(await there('big.bin')).toBe(false)
    const copy = await page.fs.promises.open(`${page.trash}/files/big.bin`, 'r')
    expect((await copy.stat()).size).toBe(size)
    for (const at of marks) expect((await copy.read(new Uint8Array(1), 0, 1, at)).buffer).toEqual(Uint8Array.of(7))
    await copy.close()
  }, 600_000)
})
