// `shell.trashItem` of what is in a picked folder, composed from the real parts over the shim's own `fs` and a real
// temporary folder for the site's files. The pick is either a real folder on disk (`support/disk-handles.ts`) or the
// in-memory one. What is judged: the original is deleted only once the trash holds a whole, checked copy of it.

import { lstat, mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../contracts/capability-api.js'
import type { DirectoryHandle } from '../../contracts/handles.js'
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
