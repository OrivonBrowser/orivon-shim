// `fs.opendir`, `fs.promises.opendir`, `fs.opendirSync` and `fs.Dir` against a real directory (tests/support/real-disk-fs.ts).
// The listing is read when the folder is opened, so the proof is that a Dir hands out the entries `readdir` gives with
// file types, that a path `readdir` cannot list fails at open in Node's words with `opendir` as the syscall, and that
// a closed Dir answers ERR_DIR_CLOSED the way Node's does (measured on Node 24).

import { posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeDirectoryHandle } from '../../tests/support/fake-directory-handle.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Coded = Error & { code?: string, syscall?: string, path?: string }
type DirOf = ReturnType<Fs['opendirSync']>

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

/** The shim's fs over a folder holding `files/a.txt`, `files/b.txt` and `files/sub/`; `withTwin` adds the Worker's synchronous channel over it. */
async function load (withTwin = false): Promise<{ fs: Fs }> {
  const made = await createRealDiskFs()
  disk = made
  await made.orivon.fs.mkdir('files/sub', { recursive: true })
  await made.orivon.fs.writeFile('files/a.txt', new TextEncoder().encode('a'))
  await made.orivon.fs.writeFile('files/b.txt', new TextEncoder().encode('bb'))
  ;(globalThis as GlobalWithOrivon).orivon = (withTwin ? { ...made.orivon, [SYNCHRONOUS]: { fs: made.syncFs } } : made.orivon) as Orivon
  return { fs: await import('../fs.js') }
}

interface Seen { name: string, parentPath: string, file: boolean, directory: boolean, link: boolean }

function seen (entry: { name: string, parentPath: string, isFile: () => boolean, isDirectory: () => boolean, isSymbolicLink: () => boolean }): Seen {
  return { name: entry.name, parentPath: entry.parentPath, file: entry.isFile(), directory: entry.isDirectory(), link: entry.isSymbolicLink() }
}

const byName = (a: Seen, b: Seen): number => a.name.localeCompare(b.name)

async function opendirCallback (fs: Fs, path: string, options?: object): Promise<DirOf> {
  return await new Promise((resolve, reject) => {
    const done = (error: Error | null, dir?: DirOf): void => { if (error !== null) reject(error); else resolve(dir as DirOf) }
    if (options === undefined) fs.opendir(path, done)
    else fs.opendir(path, options, done)
  })
}

async function readAll (dir: DirOf): Promise<Seen[]> {
  const out: Seen[] = []
  for (let entry = await dir.read(); entry !== null; entry = await dir.read()) out.push(seen(entry))
  return out
}

async function failure (run: () => unknown): Promise<Coded> {
  try {
    await run()
  } catch (error) {
    return error as Coded
  }
  throw new Error('did not fail')
}

const closedError = { code: 'ERR_DIR_CLOSED', message: 'Directory handle was closed' }

describe('the entries of a Dir', () => {
  it('are the ones readdir gives with file types, from the callback, promise and synchronous forms alike', async () => {
    const { fs } = await load(true)
    const expected = (await fs.promises.readdir('files', { withFileTypes: true })).map(seen).sort(byName)
    expect(expected.map((entry) => entry.name)).toEqual(['a.txt', 'b.txt', 'sub'])
    expect(expected.map((entry) => entry.parentPath)).toEqual(['files', 'files', 'files'])
    const viaCallback = await readAll(await opendirCallback(fs, 'files'))
    const viaPromise = await readAll(await fs.promises.opendir('files'))
    const sync = fs.opendirSync('files')
    const viaSync: Seen[] = []
    for (let entry = sync.readSync(); entry !== null; entry = sync.readSync()) viaSync.push(seen(entry))
    for (const entries of [viaCallback, viaPromise, viaSync]) expect(entries.toSorted(byName)).toEqual(expected)
    expect(expected.find((entry) => entry.name === 'sub')).toMatchObject({ file: false, directory: true, link: false })
    expect(expected.find((entry) => entry.name === 'a.txt')).toMatchObject({ file: true, directory: false })
  })

  it('come one at a time from read(), read(callback) and readSync(), in order, and then null', async () => {
    const { fs } = await load()
    const names = (await fs.promises.readdir('files')) as string[]
    const dir = await fs.promises.opendir('files')
    expect((await dir.read())?.name).toBe(names[0])
    expect(dir.readSync()?.name).toBe(names[1])
    const third = await new Promise<string | undefined>((resolve, reject) => {
      dir.read((error, entry) => { if (error !== null) reject(error); else resolve(entry?.name) })
    })
    expect(third).toBe(names[2])
    expect(await dir.read()).toBeNull()
    expect(dir.readSync()).toBeNull()
    expect(await new Promise((resolve) => { dir.read((_error, entry) => { resolve(entry) }) })).toBeNull()
  })

  it('are listed once, when the folder is opened: a file added afterwards is not seen', async () => {
    const { fs } = await load()
    const dir = await fs.promises.opendir('files')
    await fs.promises.writeFile('files/late.txt', 'late')
    expect((await readAll(dir)).map((entry) => entry.name).sort()).toEqual(['a.txt', 'b.txt', 'sub'])
    expect(((await fs.promises.readdir('files')) as string[]).sort()).toContain('late.txt')
  })

  it('are the same with the options of Node given that change nothing here, and the names are Buffers for the buffer encoding', async () => {
    const { fs } = await load()
    const plain = (await readAll(await fs.promises.opendir('files'))).toSorted(byName)
    for (const options of [{ bufferSize: 4 }, { recursive: false }, { encoding: 'utf8' }, { encoding: null }, 'utf8']) {
      expect((await readAll(await fs.promises.opendir('files', options as object))).toSorted(byName)).toEqual(plain)
    }
    const buffers: Buffer[] = []
    for (let entry = await (await fs.promises.opendir('files', { encoding: 'buffer' })).read(); entry !== null; entry = null) buffers.push(entry.name as unknown as Buffer)
    expect(buffers.every((name) => ArrayBuffer.isView(name))).toBe(true)
    const all = await fs.promises.opendir('files', 'buffer')
    const names: string[] = []
    for (let entry = await all.read(); entry !== null; entry = await all.read()) names.push(Buffer.from(entry.name as unknown as Uint8Array).toString())
    expect(names.sort()).toEqual(plain.map((entry) => entry.name))
    // `recursive` and `bufferSize` are read in dir-recursive.test.ts, beside Node's.
  })
})

describe('a Dir', () => {
  it('is an fs.Dir that carries the path it was opened with', async () => {
    const { fs } = await load(true)
    const forms = [await opendirCallback(fs, 'files'), await fs.promises.opendir('/orivon/app/files'), fs.opendirSync('files')]
    for (const dir of forms) expect(dir).toBeInstanceOf(fs.Dir)
    expect(forms.map((dir) => dir.path)).toEqual(['files', '/orivon/app/files', 'files'])
    expect((await fs.promises.opendir(new URL('file:///orivon/app/files'))).path).toBe('/orivon/app/files')
  })

  it('cannot be made without a directory handle, as Node\'s cannot', async () => {
    const { fs } = await load()
    const make = fs.Dir as unknown as new () => unknown
    expect(() => new make()).toThrow(expect.objectContaining({ code: 'ERR_MISSING_ARGS', message: 'The "handle" argument must be specified' }))
  })

  it('is read by for await, which closes it when the loop ends', async () => {
    const { fs } = await load()
    const dir = await fs.promises.opendir('files')
    const names: string[] = []
    for await (const entry of dir) names.push(entry.name)
    expect(names.sort()).toEqual(['a.txt', 'b.txt', 'sub'])
    await expect(dir.read()).rejects.toMatchObject(closedError)
    expect(() => { dir.closeSync() }).toThrow(expect.objectContaining(closedError))
  })

  it('is closed by a break out of for await, and entries() is the same iterator', async () => {
    const { fs } = await load()
    const dir = await fs.promises.opendir('files')
    for await (const entry of dir) { expect(entry.name).toBeTruthy(); break }
    await expect(dir.read()).rejects.toMatchObject(closedError)
    const other = await fs.promises.opendir('files')
    const names: string[] = []
    for await (const entry of other.entries()) names.push(entry.name)
    expect(names.length).toBe(3)
    await expect(other.close()).rejects.toMatchObject(closedError)
  })

  it('answers ERR_DIR_CLOSED to every read and close once closed', async () => {
    const { fs } = await load()
    const dir = await fs.promises.opendir('files')
    await dir.close()
    await expect(dir.read()).rejects.toMatchObject(closedError)
    expect(() => { dir.read(() => {}) }).toThrow(expect.objectContaining(closedError))
    expect(() => dir.readSync()).toThrow(expect.objectContaining(closedError))
    await expect(dir.close()).rejects.toMatchObject(closedError)
    expect(() => { dir.closeSync() }).toThrow(expect.objectContaining(closedError))
    const told = await new Promise<Error | null>((resolve) => { dir.close((error) => { resolve(error) }) })
    expect(told).toMatchObject(closedError)
  })

  it('closes with a callback, then with closeSync, and each tells the next', async () => {
    const { fs } = await load(true)
    const withCallback = await opendirCallback(fs, 'files')
    expect(await new Promise<Error | null>((resolve) => { withCallback.close((error) => { resolve(error) }) })).toBeNull()
    await expect(withCallback.read()).rejects.toMatchObject(closedError)
    const sync = fs.opendirSync('files')
    expect(sync.closeSync()).toBeUndefined()
    expect(() => sync.readSync()).toThrow(expect.objectContaining(closedError))
  })

  it('refuses a callback that is not a function, in Node\'s words', async () => {
    const { fs } = await load()
    const dir = await fs.promises.opendir('files')
    const wrong = dir.read as unknown as (callback: unknown) => void
    expect(() => { wrong.call(dir, 5) }).toThrow(expect.objectContaining({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "callback" argument must be of type function. Received type number (5)'
    }))
    const opendir = fs.opendir as unknown as (...args: unknown[]) => void
    expect(() => { opendir('files') }).toThrow(expect.objectContaining({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "callback" argument must be of type function. Received undefined'
    }))
  })

  it('is closed by Symbol.dispose and Symbol.asyncDispose, and left alone once closed', async () => {
    const { fs } = await load(true)
    const sync = fs.opendirSync('files')
    sync[Symbol.dispose]()
    expect(() => sync.readSync()).toThrow(expect.objectContaining(closedError))
    sync[Symbol.dispose]()
    const asynchronous = await fs.promises.opendir('files')
    await asynchronous[Symbol.asyncDispose]()
    await expect(asynchronous.read()).rejects.toMatchObject(closedError)
    await asynchronous[Symbol.asyncDispose]()
  })
})

describe('opening a path readdir cannot list', () => {
  it('fails ENOENT for a missing path, naming opendir and the path as passed, in every form', async () => {
    const { fs } = await load(true)
    const message = "ENOENT: no such file or directory, opendir 'nowhere'"
    const forms = [
      await failure(async () => await opendirCallback(fs, 'nowhere')),
      await failure(async () => await fs.promises.opendir('nowhere')),
      await failure(() => fs.opendirSync('nowhere'))
    ]
    for (const error of forms) expect(error).toMatchObject({ code: 'ENOENT', syscall: 'opendir', path: 'nowhere', message })
  })

  it('fails ENOTDIR for a file', async () => {
    const { fs } = await load(true)
    const message = "ENOTDIR: not a directory, opendir 'files/a.txt'"
    const forms = [
      await failure(async () => await opendirCallback(fs, 'files/a.txt')),
      await failure(async () => await fs.promises.opendir('files/a.txt')),
      await failure(() => fs.opendirSync('files/a.txt'))
    ]
    for (const error of forms) expect(error).toMatchObject({ code: 'ENOTDIR', syscall: 'opendir', path: 'files/a.txt', message })
  })

  it('fails EACCES for the app\'s root, as readdir does, naming opendir', async () => {
    const { fs } = await load(true)
    expect(await failure(async () => await fs.promises.opendir('/orivon/app'))).toMatchObject({ code: 'EACCES', syscall: 'opendir' })
    expect(await failure(async () => await fs.promises.readdir('/orivon/app'))).toMatchObject({ code: 'EACCES', syscall: 'scandir' })
    expect(await failure(() => fs.opendirSync('.'))).toMatchObject({ code: 'EACCES', syscall: 'opendir' })
  })

  it('lists the folders above the app\'s files as readdir lists them: the one entry toward the root', async () => {
    const { fs } = await load()
    expect((await readAll(await fs.promises.opendir('/'))).map((entry) => entry.name)).toEqual(['orivon'])
    expect((await readAll(fs.opendirSync('/orivon') as DirOf)).map((entry) => entry.name)).toEqual(['app'])
    expect((await fs.promises.readdir('/orivon')) as string[]).toEqual(['app'])
  })

  it('refuses a path outside the app\'s files, as every fs call does', async () => {
    const { fs } = await load()
    expect(await failure(async () => await fs.promises.opendir('/etc'))).toMatchObject({ code: 'EACCES', syscall: 'opendir' })
  })

  it('refuses opendirSync by name where there is no synchronous channel, as readdirSync does', async () => {
    const { fs } = await load()
    expect(() => fs.opendirSync('files')).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED', api: 'fs.opendirSync' }))
    expect(() => fs.readdirSync('files')).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED', api: 'fs.readdirSync' }))
  })
})

describe('a picked path', () => {
  it('opens a picked folder by the asynchronous calls, lists a picked file\'s folder, and is ENOSYS for opendirSync', async () => {
    const registry = await import('../../../shim-electron/picked-paths.js')
    const fs = await import('../fs.js')
    const folder = createFakeDirectoryHandle()
    folder.put('inside.txt', 'x')
    folder.put('second.txt', 'y')
    const path = registry.registerPickedDirectory(folder.handle)
    expect((await readAll(await fs.promises.opendir(path))).map((entry) => entry.name)).toEqual(['inside.txt', 'second.txt'])
    expect(() => fs.opendirSync(path)).toThrow(expect.objectContaining({ code: 'ENOSYS' }))
    const file = registry.registerPickedFile(createFakeFileHandle(new Uint8Array(1)).handle, 'only.txt')
    expect((await readAll(await fs.promises.opendir(posix.dirname(file)))).map((entry) => entry.name)).toEqual(['only.txt'])
    expect(await failure(async () => await fs.promises.opendir(file))).toMatchObject({ code: 'ENOTDIR', syscall: 'opendir' })
  })
})

describe('the module forms', () => {
  it('fs/promises exports opendir, the one fs.promises holds', async () => {
    const { fs } = await load()
    const module = await import('../promises.js')
    expect(module.opendir).toBe(fs.promises.opendir)
    expect(module.default.opendir).toBe(module.opendir)
    expect(fs.default.opendir).toBe(fs.opendir)
    expect(fs.default.Dir).toBe(fs.Dir)
  })
})
