// `shell.trashItem` of the realm's `electron`, composed from the real parts, over the shim's own `fs` (`src/shim/fs/`),
// which the runtime holds as the `fs` a bundle requires, and over a real temporary folder standing in for the files
// the site keeps. It moves what `fs.rename` of the same path moves, into the site's trash, and nothing else.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../contracts/capability-api.js'
import { createFakeFileHandle } from '../../shim/tests/support/fake-file-handle.js'
import { createRealDiskFs, type RealDiskFs } from '../../shim/tests/support/real-disk-fs.js'
import { ElectronShimError } from '../errors.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
})

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk.cleanup()
})

/** The realm's `electron` with the shim's `fs` as the runtime's own, the way a built app's runtime carries it. */
async function load () {
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
  const { realPage } = await import('./support/real-page.js')
  const picked = await import('../picked-paths.js')
  const fs = await import('../../shim/fs/fs.js')
  const page = realPage()
  page.runtime.define('fs', fs)
  ;(page.global as { __orivonElectron?: unknown }).__orivonElectron = { runtime: page.runtime }
  const home = (page.electron.app as { getPath: (name: string) => string }).getPath('home')
  return { shell: page.electron.shell as { trashItem: (path: string) => Promise<void> }, picked, fs, home }
}

async function put (path: string, text = 'data'): Promise<void> {
  await mkdir(join(disk.root, path, '..'), { recursive: true })
  await writeFile(join(disk.root, path), text)
}

const rejection = async (promise: Promise<unknown>): Promise<Error> => {
  try { await promise } catch (error) { return error as Error }
  throw new Error('expected a rejection')
}

describe('shell.trashItem over the site\'s own files', () => {
  it('takes a file from its place and resolves undefined; the trash of the site\'s folder holds it', async () => {
    await put('Downloads/film.mp4', 'frames')
    const { shell } = await load()
    await expect(shell.trashItem('/orivon/app/Downloads/film.mp4')).resolves.toBeUndefined()
    expect(await disk.existsOnDisk('Downloads/film.mp4')).toBe(false)
    expect(await disk.existsOnDisk('Downloads')).toBe(true)
  })

  it('takes a folder with what it holds', async () => {
    await put('Downloads/season/one.mp4')
    await put('Downloads/season/more/two.mp4')
    await put('Downloads/keep.txt')
    const { shell } = await load()
    await expect(shell.trashItem('/orivon/app/Downloads/season')).resolves.toBeUndefined()
    expect(await disk.existsOnDisk('Downloads/season')).toBe(false)
    expect(await disk.readRealFile('Downloads/keep.txt')).toBe('data')
  })

  it('takes a path as a relative one to the site\'s files, as fs does', async () => {
    await put('notes/a.txt')
    const { shell } = await load()
    await shell.trashItem('notes/a.txt')
    expect(await disk.existsOnDisk('notes/a.txt')).toBe(false)
  })

  it('is the file fs.rm reaches: one the site\'s own fs wrote is deleted, and fs says it is gone', async () => {
    const { shell, fs } = await load()
    await fs.promises.mkdir('Downloads', { recursive: true })
    await fs.promises.writeFile('Downloads/sintel.mp4', 'film')
    await shell.trashItem('/orivon/app/Downloads/sintel.mp4')
    await expect(fs.promises.stat('Downloads/sintel.mp4')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects with Electron\'s error, and the fs\'s reason after it, where there is nothing to delete', async () => {
    const { shell } = await load()
    const error = await rejection(shell.trashItem('/orivon/app/Downloads/gone.mp4'))
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(ElectronShimError)
    expect(error.message).toMatch(/^Failed to move item to trash: ENOENT: no such file or directory, lstat '\/orivon\/app\/Downloads\/gone\.mp4'$/)
    expect((error.cause as { code?: string }).code).toBe('ENOENT')
  })

  it.each(['/home/person/film.mp4', '/etc/passwd', '/orivon/other', '/orivon', '/', '/orivon/app/../outside', '../outside'])(
    'rejects, and deletes nothing, for %s, which is not one of the site\'s files', async (path) => {
      await put('Downloads/film.mp4')
      const { shell } = await load()
      const error = await rejection(shell.trashItem(path))
      expect(error.message).toMatch(/^Failed to move item to trash: EACCES: permission denied/)
      expect(await disk.existsOnDisk('Downloads/film.mp4')).toBe(true)
    })

  it.each(['/orivon/app', '/orivon/app/', '.'])('rejects for the site\'s own folder %j, which nothing may remove, and keeps its files', async (path) => {
    await put('Downloads/film.mp4')
    const { shell } = await load()
    const error = await rejection(shell.trashItem(path))
    expect(error.message).toMatch(/^Failed to move item to trash: EACCES: permission denied/)
    expect(await disk.existsOnDisk('Downloads/film.mp4')).toBe(true)
  })

  it('rejects for a file picked by itself, which nothing can delete, and the pick is left as it was', async () => {
    const { shell, picked, fs, home } = await load()
    const pick = createFakeFileHandle(new TextEncoder().encode('theirs'))
    const path = picked.registerPickedFile(pick.handle, 'theirs.txt')
    const error = await rejection(shell.trashItem(path))
    expect(error.message).toBe(`Failed to move item to trash: ${path} was picked by itself, and the browser gives no call that deletes it: ` +
      'only what is in a picked folder can go to the trash')
    expect(new TextDecoder().decode(pick.bytes())).toBe('theirs')
    expect(await fs.promises.readFile(path, 'utf8')).toBe('theirs')
    await expect(fs.promises.stat(`${home}/.local/share/Trash/files/theirs.txt`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('answers every call with a promise: a bad argument rejects, nothing throws', async () => {
    const { shell } = await load()
    for (const value of [undefined, 3, '']) {
      let promise: Promise<unknown> | undefined
      expect(() => { promise = shell.trashItem(value as never) }).not.toThrow()
      await expect(promise).rejects.toMatchObject({ name: 'ElectronShimError', reason: 'invalid-usage', api: 'shell.trashItem' })
    }
  })

  it('keeps what it moved in the trash of the site\'s folder, with its .trashinfo', async () => {
    await put('Downloads/film.mp4', 'frames')
    const { shell, fs, home } = await load()
    await shell.trashItem('/orivon/app/Downloads/film.mp4')
    await expect(fs.promises.readFile(`${home}/.local/share/Trash/files/film.mp4`, 'utf8')).resolves.toBe('frames')
    await expect(fs.promises.readFile(`${home}/.local/share/Trash/info/film.mp4.trashinfo`, 'utf8')).resolves.toContain('Path=/orivon/app/Downloads/film.mp4')
  })
})
