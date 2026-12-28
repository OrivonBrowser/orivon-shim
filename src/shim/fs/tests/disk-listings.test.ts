// A browser whose listing says what each entry is, and that has `rmdir`, is asked once where one call a name was made: a
// folder of 1,000 entries, the root, `opendir`, `glob`, the recursive walk, and `rmdir`. Each answer is compared with a
// browser without the members, where everything is as before.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createEntryDiskFs, type EntryDisk } from '../../tests/support/entry-disk-fs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const disks: EntryDisk[] = []

async function load (options: Parameters<typeof createEntryDiskFs>[0] = {}): Promise<{ disk: EntryDisk, fs: typeof import('../fs.js') }> {
  const disk = await createEntryDiskFs(options)
  disks.push(disk)
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
  return { disk, fs: await import('../fs.js') }
}

async function wide (disk: EntryDisk, count: number): Promise<void> {
  await mkdir(join(disk.root, 'big'))
  await Promise.all(Array.from({ length: count }, async (_, index) => {
    if (index % 4 === 0) await mkdir(join(disk.root, 'big', `d${String(index)}`))
    else await writeFile(join(disk.root, 'big', `f${String(index)}`), 'x')
  }))
}

interface Listed { readonly name: unknown, isFile: () => boolean, isDirectory: () => boolean }

const kindsOf = (entries: readonly unknown[]): string[] =>
  (entries as readonly Listed[]).map((entry) => `${String(entry.name)}:${entry.isFile() ? 'f' : entry.isDirectory() ? 'd' : '?'}`).sort()

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await Promise.all(disks.splice(0).map(async (disk) => { await disk.cleanup() }))
})

describe('a listing that says kinds', () => {
  it('lists 1,000 entries with a handful of calls, where one without them asks about each', async () => {
    const told = await load()
    await wide(told.disk, 1000)
    const entries = await told.fs.promises.readdir('big', { withFileTypes: true })
    const cost = told.disk.calls.length

    vi.resetModules()
    const old = await load({ without: ['kinds'] })
    await wide(old.disk, 1000)
    const before = await old.fs.promises.readdir('big', { withFileTypes: true })

    expect(kindsOf(entries)).toStrictEqual(kindsOf(before))
    expect(entries).toHaveLength(1000)
    expect(cost).toBeLessThanOrEqual(4)
    expect(old.disk.calls.length).toBeGreaterThanOrEqual(1000)
  }, 60_000)

  it('does the same synchronously', async () => {
    const { disk, fs } = await load({ withSync: true })
    await wide(disk, 1000)
    const entries = fs.readdirSync('big', { withFileTypes: true })
    const kinds = kindsOf(entries)
    expect(kinds).toHaveLength(1000)
    expect(kinds.filter((kind) => kind.endsWith(':d'))).toHaveLength(250)
    expect(disk.calls.length).toBeLessThanOrEqual(4)
  }, 60_000)

  it('lists the root as the disk has it, without the shim\'s own folders', async () => {
    const { disk, fs } = await load({ withSync: true })
    await writeFile(join(disk.root, 'put-by-another'), 'x')
    await fs.promises.mkdir('made')
    await fs.promises.symlink('made', 'link')
    const entries = await fs.promises.readdir('.', { withFileTypes: true })
    expect(entries.map((entry) => entry.name)).toStrictEqual(['link', 'made', 'put-by-another'])
    expect(entries.map((entry) => entry.isSymbolicLink())).toStrictEqual([true, false, false])
    expect(fs.readdirSync('.')).toStrictEqual(['link', 'made', 'put-by-another'])
  })

  it('keeps a link a link and a hard link a file', async () => {
    const { fs } = await load({ withSync: true })
    await fs.promises.mkdir('a/sub', { recursive: true })
    await fs.promises.writeFile('a/file', 'x')
    await fs.promises.symlink('sub', 'a/soft')
    await fs.promises.link('a/file', 'a/hard')
    const expected = ['file:f', 'hard:f', 'soft:?', 'sub:d']
    expect(kindsOf(await fs.promises.readdir('a', { withFileTypes: true }))).toStrictEqual(expected)
    expect(kindsOf(fs.readdirSync('a', { withFileTypes: true }))).toStrictEqual(expected)
  })

  it('serves opendir, glob and the recursive walk without a stat a name', async () => {
    const { disk, fs } = await load()
    await wide(disk, 40)
    const dir = await fs.promises.opendir('big')
    const seen: string[] = []
    for await (const entry of dir) seen.push(entry.name)
    expect(seen).toHaveLength(40)
    expect(await fs.promises.readdir('big', { recursive: true })).toHaveLength(40)
    const found: string[] = []
    for await (const path of fs.promises.glob('big/f*')) found.push(path as string)
    expect(found).toHaveLength(30)
    expect(disk.calls.filter((call) => call.startsWith('stat big/'))).toStrictEqual([])
  })

  it('asks a browser without it for the root once', async () => {
    const { disk, fs } = await load({ without: ['kinds'] })
    await fs.promises.writeFile('a', 'x')
    expect(await fs.promises.readdir('.')).toStrictEqual(['a'])
    expect(await fs.promises.readdir('.')).toStrictEqual(['a'])
    expect(disk.calls.filter((call) => call === 'readdir .')).toHaveLength(1)
  })
})

describe('rmdir', () => {
  const forms = [
    ['promise', async (fs: typeof import('../fs.js'), path: string) => { await fs.promises.rmdir(path) }],
    ['synchronous', async (fs: typeof import('../fs.js'), path: string) => { fs.rmdirSync(path) }]
  ] as const

  for (const [name, remove] of forms) {
    it(`is one call, with Node's errors (${name})`, async () => {
      const { disk, fs } = await load({ withSync: true })
      await mkdir(join(disk.root, 'full/inside'), { recursive: true })
      await mkdir(join(disk.root, 'empty'))
      await writeFile(join(disk.root, 'file'), 'x')
      await mkdir(join(disk.root, 'target'))
      await symlink('target', join(disk.root, 'hostlink'))
      await fs.promises.symlink('target', 'link')
      await fs.promises.readdir('full')
      disk.calls.length = 0
      await remove(fs, 'empty')
      expect(disk.calls.filter((call) => !call.includes('.orivon'))).toStrictEqual(['rmdir empty'])
      await expect(remove(fs, 'full')).rejects.toMatchObject({ code: 'ENOTEMPTY', syscall: 'rmdir', message: "ENOTEMPTY: directory not empty, rmdir 'full'" })
      await expect(remove(fs, 'file')).rejects.toMatchObject({ code: 'ENOTDIR', message: "ENOTDIR: not a directory, rmdir 'file'" })
      await expect(remove(fs, 'link')).rejects.toMatchObject({ code: 'ENOTDIR', message: "ENOTDIR: not a directory, rmdir 'link'" })
      await expect(remove(fs, 'gone')).rejects.toMatchObject({ code: 'ENOENT', message: "ENOENT: no such file or directory, rmdir 'gone'" })
      expect(await fs.promises.readlink('link')).toBe('target')
    })
  }

  for (const [name, remove] of forms) {
    it(`is still the one step once the app keeps a link somewhere else (${name})`, async () => {
      const { disk, fs } = await load({ withSync: true })
      await fs.promises.mkdir('target')
      await fs.promises.symlink('target', 'link')
      await fs.promises.mkdir('empty')
      disk.calls.length = 0
      await remove(fs, 'empty')
      const asked = disk.calls.filter((call) => !call.includes('.orivon'))
      expect(asked).toContain('rmdir empty')
      expect(asked.filter((call) => call.startsWith('rm '))).toStrictEqual([])
    })
  }

  it('looks and then removes where the browser has none, on a page and in a Worker', async () => {
    const page = await load({ without: ['rmdir'] })
    await page.fs.promises.mkdir('a')
    await page.fs.promises.rmdir('a')
    expect(page.disk.calls.filter((call) => call.startsWith('rmdir'))).toStrictEqual([])

    vi.resetModules()
    const worker = await load()
    let asked = 0
    ;(worker.disk.orivon.fs as { rmdir: unknown }).rmdir = async () => { asked += 1; throw new TypeError('orivon has no method fs.rmdir') }
    for (const folder of ['b', 'c']) {
      await worker.fs.promises.mkdir(folder)
      await worker.fs.promises.rmdir(folder)
    }
    expect(await worker.fs.promises.readdir('.')).toStrictEqual([])
    expect(asked).toBe(1)
  })
})

describe('a picked folder', () => {
  async function pickedWith (members: Record<string, unknown>): Promise<{ fs: typeof import('../fs.js'), path: string, calls: string[] }> {
    const { fs } = await load()
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const { createFakeDirectoryHandle } = await import('../../tests/support/fake-directory-handle.js')
    const fake = createFakeDirectoryHandle()
    const path = registerPickedDirectory(Object.assign(fake.handle, members))
    return { fs, path, calls: fake.calls }
  }

  it('takes the kinds from the listing and removes a folder in one call', async () => {
    const removed: string[] = []
    const entries = [{ name: 'a.txt', isFile: true, isDirectory: false }, { name: 'sub', isFile: false, isDirectory: true }]
    const { fs, path, calls } = await pickedWith({ readdir: async () => entries, rmdir: async (at: string) => { removed.push(at) } })
    expect(kindsOf(await fs.promises.readdir(path, { withFileTypes: true }))).toStrictEqual(['a.txt:f', 'sub:d'])
    await fs.promises.rmdir(`${path}/sub`)
    expect(removed).toStrictEqual(['sub'])
    expect(calls.filter((call) => call.startsWith('stat') || call.startsWith('rm'))).toStrictEqual([])
  })
})
