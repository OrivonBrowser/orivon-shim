// What `stat`, `lstat`, `fstat`, `readdir` and `opendir` answer, as classes: every `Stats` is an `instanceof fs.Stats`,
// `{ bigint: true }` gives Node's `BigIntStats`, and every entry of `readdir` with file types is an `fs.Dirent`. The
// disk under the shim is real (tests/support/real-disk-fs.ts); the option's reading is held to Node's own `node:fs`.

import nodeFs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

/** The shim's fs over a folder holding `files/a.txt` and `files/sub/`; the Worker's synchronous channel is over it as well. */
async function load (): Promise<Fs> {
  const made = await createRealDiskFs()
  disk = made
  await made.orivon.fs.mkdir('files/sub', { recursive: true })
  await made.orivon.fs.writeFile('files/a.txt', new TextEncoder().encode('abc'))
  ;(globalThis as GlobalWithOrivon).orivon = { ...made.orivon, [SYNCHRONOUS]: { fs: made.syncFs } } as Orivon
  return await import('../fs.js')
}

const className = (value: unknown): string => (value as object).constructor.name

function asCallback<T> (call: (done: (error: Error | null, result?: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => { call((error, result) => { if (error !== null) reject(error); else resolve(result as T) }) })
}

async function opened (fs: Fs, path: string): Promise<number> {
  return await asCallback<number>((done) => { fs.open(path, 'r', done as never) })
}

describe('the Stats a call answers', () => {
  it('is an instance of fs.Stats from every form of stat, lstat and fstat, and a directory reads as one', async () => {
    const fs = await load()
    const fd = await opened(fs, 'files/a.txt')
    const syncFd = fs.openSync('files/a.txt', 'r')
    const answers = [
      await asCallback((done) => { fs.stat('files/a.txt', done as never) }),
      await asCallback((done) => { fs.lstat('files/a.txt', done as never) }),
      await asCallback((done) => { fs.fstat(fd, done as never) }),
      fs.statSync('files/a.txt'),
      fs.lstatSync('files/a.txt'),
      fs.fstatSync(syncFd),
      await fs.promises.stat('files/a.txt'),
      await fs.promises.lstat('files/a.txt'),
      await (await fs.promises.open('files/a.txt')).stat()
    ]
    for (const answer of answers) {
      expect(answer).toBeInstanceOf(fs.Stats)
      expect(answer).toBeInstanceOf(fs.default.Stats)
      expect(className(answer)).toBe('Stats')
      expect((answer as { size: number }).size).toBe(3)
      expect((answer as { isFile: () => boolean }).isFile()).toBe(true)
    }
    expect(fs.statSync('files/sub')?.isDirectory()).toBe(true)
    expect(Object.keys(fs.statSync('files/a.txt')!)).toEqual(Object.keys(nodeFs.statSync('.')))
  })

  it('is not an instance of fs.Stats when bigint is asked, but of the BigIntStats Node has, in every form', async () => {
    const fs = await load()
    const fd = await opened(fs, 'files/a.txt')
    const syncFd = fs.openSync('files/a.txt', 'r')
    const answers = [
      await asCallback((done) => { fs.stat('files/a.txt', { bigint: true }, done as never) }),
      await asCallback((done) => { fs.lstat('files/a.txt', { bigint: true }, done as never) }),
      await asCallback((done) => { fs.fstat(fd, { bigint: true }, done as never) }),
      fs.statSync('files/a.txt', { bigint: true }),
      fs.lstatSync('files/a.txt', { bigint: true }),
      fs.fstatSync(syncFd, { bigint: true }),
      await fs.promises.stat('files/a.txt', { bigint: true }),
      await fs.promises.lstat('files/a.txt', { bigint: true }),
      await (await fs.promises.open('files/a.txt')).stat({ bigint: true })
    ]
    const nodeKeys = Object.keys(nodeFs.statSync('.', { bigint: true }))
    for (const answer of answers) {
      expect(answer).not.toBeInstanceOf(fs.Stats)
      expect(className(answer)).toBe('BigIntStats')
      expect(Object.keys(answer as object)).toEqual(nodeKeys)
      expect((answer as { size: bigint }).size).toBe(3n)
      expect((answer as { isFile: () => boolean }).isFile()).toBe(true)
      expect((answer as { mtime: Date }).mtime.getTime()).toBe(Number((answer as { mtimeMs: bigint }).mtimeMs))
    }
  })

  it('reads the option as Node does: only true asks for bigints, a string or number asks for nothing, null throws a TypeError', async () => {
    const fs = await load()
    for (const options of [{ bigint: 1 }, { bigint: 'x' }, { bigint: false }, 'utf8', 5, undefined]) {
      expect(className(fs.statSync('files/a.txt', options as never)), String(options)).toBe('Stats')
      expect(className(nodeFs.statSync('.', options as never)), String(options)).toBe('Stats')
      expect(className(await fs.promises.stat('files/a.txt', options as never))).toBe('Stats')
      expect(className(await asCallback((done) => { fs.stat('files/a.txt', options as never, done as never) }))).toBe('Stats')
    }
    expect(() => fs.statSync('files/a.txt', null as never)).toThrow(TypeError)
    expect(() => { fs.stat('files/a.txt', null as never, () => {}) }).toThrow(TypeError)
    await expect(fs.promises.stat('files/a.txt', null as never)).rejects.toThrow(TypeError)
    const handle = await fs.promises.open('files/a.txt')
    await expect(handle.stat(null as never)).rejects.toThrow(TypeError)
    expect(() => fs.fstatSync(3, null as never)).toThrow(TypeError)
  })

  it('answers a missing path as undefined with throwIfNoEntry false, bigints asked or not, and as ENOENT otherwise', async () => {
    const fs = await load()
    expect(fs.statSync('nothing', { bigint: true, throwIfNoEntry: false })).toBeUndefined()
    expect(fs.lstatSync('nothing', { bigint: true, throwIfNoEntry: false })).toBeUndefined()
    expect(() => fs.statSync('nothing', { bigint: true })).toThrow(/ENOENT/)
    await expect(fs.promises.stat('nothing', { bigint: true })).rejects.toThrow(/ENOENT/)
  })
})

describe('the Dirent a call answers', () => {
  it('is an instance of fs.Dirent from readdir in every form and from opendir, with Node\'s own fields', async () => {
    const fs = await load()
    const lists = [
      await asCallback<unknown[]>((done) => { fs.readdir('files', { withFileTypes: true }, done as never) }),
      fs.readdirSync('files', { withFileTypes: true }),
      await fs.promises.readdir('files', { withFileTypes: true }),
      [...await (async () => { const out = []; for await (const entry of await fs.promises.opendir('files')) out.push(entry); return out })()]
    ]
    for (const list of lists) {
      expect(list.map((entry) => (entry as { name: string }).name).sort()).toEqual(['a.txt', 'sub'])
      for (const entry of list) {
        expect(entry).toBeInstanceOf(fs.Dirent)
        expect(entry).toBeInstanceOf(fs.default.Dirent)
        expect(Object.keys(entry as object)).toEqual(['name', 'parentPath'])
        expect((entry as { parentPath: string }).parentPath).toBe('files')
      }
    }
  })
})
