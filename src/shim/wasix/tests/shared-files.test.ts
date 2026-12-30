// The file system when other writers work in the same site, and past the browser's bound on open files: no data is
// lost, a program is told what is true, and it is given what Linux gives.

import { existsSync } from 'node:fs'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { entryNameFor } from '../../fs/link-entry-name.js'
import { encodeEntry, LINK_DIR } from '../../fs/link-store.js'
import type { StoreFs } from '../../fs/link-store.js'
import { GuestMemory } from '../../wasi/memory.js'
import { Fdflags, Oflags } from '../../wasi/preview1/flags.js'
import { fileDescriptorCalls } from '../kernel/calls/files-fd.js'
import type { Call, OpenFile } from '../kernel/types.js'
import { vfsFor } from '../kernel/vfs/index.js'
import { poll } from '../kernel/waiting/poll.js'
import { errnoOf, type ErrnoName } from '../kernel/vfs/errno.js'
import type { RegularFile } from '../kernel/vfs/file.js'
import { makeDirectory, makeSymlink, removeDirectory, renamePath, unlinkFile } from '../kernel/vfs/names.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined

const opened: Array<Awaited<ReturnType<typeof openPath>>> = []

afterEach(async () => {
  for (const file of opened.splice(0)) await Promise.resolve(file.release()).catch(() => {})
  await disk?.cleanup()
  disk = undefined
  vi.resetModules()
})

const noCall = undefined as unknown as Call
const READ = 2n
const WRITE = 64n
const { CREAT, TRUNC } = Oflags

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const text = (data: Uint8Array): string => new TextDecoder().decode(data)
const refusal = (name: ErrnoName): object => ({ errno: errnoOf(name) })

interface World {
  readonly vfs: Vfs
  readonly root: string
  readonly disk: RealDiskFs
  /** Handles the store holds for the site now. */
  readonly held: () => number
}

/** A file system over a new folder, with the browser's bound on open files and whatever `wrap` changes of the store. */
async function world (wrap: (fs: StoreFs) => Partial<StoreFs> = () => ({})): Promise<World> {
  const made = await createRealDiskFs()
  disk = made
  let held = 0
  const bounded: StoreFs['open'] = async (path, flags) => {
    if (held >= 64) throw Object.assign(new Error('origin holds 64 file handles'), { code: 'limit', platformCode: 'EMFILE' })
    held++
    try {
      const handle = await made.orivon.fs.open(path, flags)
      return { ...handle, close: async () => { held--; await handle.close() } }
    } catch (error) {
      held--
      throw error
    }
  }
  const fs: StoreFs = Object.assign(Object.create(made.orivon.fs) as StoreFs, { open: bounded })
  return { vfs: new Vfs(Object.assign(Object.create(fs) as StoreFs, wrap(fs))), root: made.root, disk: made, held: () => held }
}

async function open (vfs: Vfs, path: string, oflags = 0, rights = READ, fdflags = 0): ReturnType<typeof openPath> {
  const file = await openPath(vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags })
  opened.push(file)
  return file
}

/** Releases a file the test is done with, so that the one at the end does not. */
async function done (file: Awaited<ReturnType<typeof openPath>>): Promise<void> {
  opened.splice(opened.indexOf(file), 1)
  await file.release()
}

async function put (vfs: Vfs, path: string, data: string): Promise<void> {
  const file = await open(vfs, path, CREAT | TRUNC, WRITE)
  await file.write(noCall, bytes(data))
  await done(file)
}

async function get (vfs: Vfs, path: string): Promise<string> {
  const file = await open(vfs, path)
  const data = await file.read(noCall, 1000)
  await done(file)
  return text(data)
}

/** A link as a page's fs.symlink or another program of the site makes it. */
async function linkFromOutside (root: string, key: string, target: string): Promise<void> {
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(root, LINK_DIR), { recursive: true })
  await writeFile(join(root, LINK_DIR, entryNameFor(key)), encodeEntry({ path: key, target }))
  await writeFile(join(root, key), '')
}

const aged = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 30)) }

describe('rmdir while another program writes', () => {
  it('keeps a file made after the folder was seen empty, and says it is not empty', async () => {
    let intrude: (() => Promise<void>) | undefined
    const { vfs, root } = await world((fs) => ({
      // The removal's first step after it has seen the folder empty.
      rename: async (from, to) => {
        const run = intrude
        intrude = undefined
        await run?.()
        await fs.rename(from, to)
      }
    }))
    await makeDirectory(vfs, undefined, '/', '/d')
    intrude = async () => { await writeFile(join(root, 'd', 'precious'), 'data') }
    await expect(removeDirectory(vfs, undefined, '/', '/d')).rejects.toMatchObject(refusal('ENOTEMPTY'))
    expect(await readFile(join(root, 'd', 'precious'), 'utf8')).toBe('data')
  })
})

describe('links another program made or changed', () => {
  it('writes through one it has not met with O_CREAT|O_TRUNC, leaving the link a link', async () => {
    const { vfs, root } = await world()
    await put(vfs, '/real', 'old')
    await expect(open(vfs, '/nothing')).rejects.toThrow()
    await linkFromOutside(root, 'link', 'real')
    await aged()
    await put(vfs, '/link', 'new text')
    expect(await readFile(join(root, 'real'), 'utf8')).toBe('new text')
    expect((await stat(join(root, 'link'))).size).toBe(0)
  })

  it('follows one pointed elsewhere since it was read', async () => {
    const { vfs, root } = await world()
    await put(vfs, '/v1', 'one')
    await put(vfs, '/v2', 'two')
    await linkFromOutside(root, 'current', 'v1')
    expect(await get(vfs, '/current')).toBe('one')
    await linkFromOutside(root, 'current', 'v2')
    await aged()
    expect(await get(vfs, '/current')).toBe('two')
    expect(await vfs.readlink('/', '/current', noCall)).toBe('v2')
  })

  it('takes an ordinary file that replaced one for the file it is', async () => {
    const { vfs, root } = await world()
    await put(vfs, '/v1', 'one')
    await linkFromOutside(root, 'current', 'v1')
    expect(await get(vfs, '/current')).toBe('one')
    await rm(join(root, LINK_DIR, entryNameFor('current')))
    await writeFile(join(root, 'current'), 'a file now')
    await aged()
    expect(await get(vfs, '/current')).toBe('a file now')
    await put(vfs, '/current', 'mine')
    expect(await readFile(join(root, 'v1'), 'utf8')).toBe('one')
    await rm(join(root, 'current'))
    await aged()
    await expect(open(vfs, '/current')).rejects.toMatchObject(refusal('ENOENT'))
  })
})

describe('appending', () => {
  const line = (who: string, at: number): string => `${who} ${String(at).padStart(3, '0')}\n`
  const LINES = 40

  /** Every line two families, and whoever `beside` is, append to one file at once. */
  async function appended (one: World, beside: () => Promise<void> = async () => {}, site: StoreFs = one.disk.orivon.fs): Promise<string[]> {
    const two = new Vfs(site)
    const files = await Promise.all([one.vfs, two].map(async (vfs) => await open(vfs, '/log', CREAT, WRITE, Fdflags.APPEND)))
    await Promise.all([
      ...files.map(async (file, who) => {
        for (let at = 0; at < LINES; at++) await file.write(noCall, bytes(line(`p${who}`, at)))
      }),
      beside()
    ])
    for (const file of files) await done(file)
    return (await readFile(join(one.root, 'log'), 'utf8')).split('\n').filter(Boolean)
  }

  it('loses nothing when two families write one file at once', async () => {
    expect(await appended(await world())).toHaveLength(2 * LINES)
  })

  // macOS has no write that goes to the end wherever that is by then, and a Node program does not take the kernel's lock.
  it.skipIf(process.platform === 'darwin')('loses nothing when a Node program writes it too', async () => {
    const one = await world()
    expect(await appended(one, async () => {
      const handle = await one.disk.orivon.fs.open('log', 'a')
      for (let at = 0; at < LINES; at++) await handle.write({ position: 0, data: bytes(line('nd', at)) })
      await handle.close()
    })).toHaveLength(3 * LINES)
  })

  it('writes at the end where the system writes where it is told, as macOS does', async () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel', locks: navigator.locks })
    try {
      // A handle opened to append that takes the position it is given at its word.
      const told = (fs: StoreFs): StoreFs => ({ ...fs, open: async (path, flags) => await fs.open(path, flags.startsWith('a') ? 'r+' : flags) })
      const one = await world(told)
      await put(one.vfs, '/log', 'before\n')
      expect(await appended(one, undefined, told(one.disk.orivon.fs))).toHaveLength(1 + 2 * LINES)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a write at a place in a file that is open to append', () => {
  /** `/log` open to read and append, `abcdef` in it, its handle one that appends. */
  async function appending (): Promise<World & { file: RegularFile }> {
    const one = await world()
    const file = await open(one.vfs, '/log', CREAT, READ | WRITE, Fdflags.APPEND) as RegularFile
    await file.write(noCall, bytes('abcdef'))
    return { ...one, file }
  }
  const all = async (file: RegularFile): Promise<string> => new TextDecoder().decode(await file.readAt(0, 10_000))

  it('goes there once the file is deleted', async () => {
    const { vfs, file } = await appending()
    await unlinkFile(vfs, undefined, '/', 'log')
    await file.overwrite(1, bytes('XY'))
    expect(await all(file)).toBe('aXYdef')
    await file.write(noCall, bytes('g'))
    expect(await all(file)).toBe('aXYdefg')
    await done(file)
  })

  it('goes there once another file is renamed over it', async () => {
    const { vfs, root, file } = await appending()
    await put(vfs, '/other', 'the other')
    await renamePath(vfs, undefined, '/', 'other', '/', 'log')
    await file.overwrite(1, bytes('XY'))
    expect(await all(file)).toBe('aXYdef')
    await done(file)
    expect(await readFile(join(root, 'log'), 'utf8')).toBe('the other')
  })

  it('goes there when the file is deleted while something is appended', async () => {
    for (let round = 0; round < 20; round++) {
      const { vfs, file } = await appending()
      await file.overwrite(0, bytes('a'))
      await Promise.all([file.write(noCall, bytes('g')), unlinkFile(vfs, undefined, '/', 'log')])
      await file.overwrite(1, bytes('XY'))
      expect(await all(file)).toBe('aXYdefg')
      await done(file)
    }
  })

  it('goes there while others append, and nothing appended is lost', async () => {
    const { file } = await appending()
    await Promise.all(Array.from({ length: 100 }, async (_, n) => {
      if (n % 2 === 0) await file.write(noCall, bytes('z'))
      else await file.writeBack(1, bytes('XY'), bytes('bc'))
    }))
    expect(await all(file)).toBe(`aXYdef${'z'.repeat(50)}`)
    await done(file)
  })

  it('is refused, never put at the end, once the site itself has another file there', async () => {
    const { root, file } = await appending()
    await rm(join(root, 'log'))
    await expect(file.overwrite(1, bytes('XY'))).rejects.toMatchObject(refusal('ESTALE'))
    expect(await all(file)).toBe('abcdef')
    await done(file)
  })
})

describe('more open files than the browser gives handles', () => {
  it('reads and writes 300 of them in turn, holding no more than the browser allows', async () => {
    const { vfs, held } = await world()
    const files = []
    for (let i = 0; i < 300; i++) {
      files.push(await open(vfs, `/f${i}`, CREAT, READ | WRITE))
      await files[i]?.write(noCall, bytes(`a${i} `))
    }
    for (const round of ['b', 'c']) {
      for (const [i, file] of files.entries()) await file.write(noCall, bytes(`${round}${i} `))
      expect(held()).toBeLessThanOrEqual(64)
    }
    for (const [i, file] of files.entries()) {
      const reread = await open(vfs, `/f${i}`)
      expect(text(await reread.read(noCall, 100))).toBe(`a${i} b${i} c${i} `)
      await done(reread)
      await done(file)
    }
    // The last is closed behind the program.
    await vi.waitFor(() => { expect(held()).toBe(0) })
  })

  it('keeps a removed file readable, and one renamed over', async () => {
    const { vfs } = await world()
    await put(vfs, '/gone', 'removed')
    await put(vfs, '/old', 'replaced')
    await put(vfs, '/new', 'other')
    const gone = await open(vfs, '/gone')
    const old = await open(vfs, '/old')
    const many = []
    await unlinkFile(vfs, undefined, '/', '/gone')
    await renamePath(vfs, undefined, '/', '/new', '/', '/old')
    for (let i = 0; i < 60; i++) many.push(await open(vfs, `/m${i}`, CREAT, WRITE))
    expect(text(await gone.read(noCall, 100))).toBe('removed')
    expect(text(await old.read(noCall, 100))).toBe('replaced')
  })

  it('answers ESTALE for a file another writer replaced while its handle was given back', async () => {
    const { vfs, root } = await world()
    await put(vfs, '/f', 'mine')
    const file = await open(vfs, '/f')
    for (let i = 0; i < 64; i++) await open(vfs, `/m${i}`, CREAT, WRITE)
    await writeFile(join(root, 'f'), 'somebody else')
    await expect(file.read(noCall, 100)).rejects.toMatchObject(refusal('ESTALE'))
  })

  it('answers EMFILE at once when none can be given back', async () => {
    const { vfs } = await world()
    for (let i = 0; i < 64; i++) {
      await open(vfs, `/f${i}`, CREAT, WRITE)
      await unlinkFile(vfs, undefined, '/', `/f${i}`)
    }
    const started = performance.now()
    await expect(open(vfs, '/one-more', CREAT, WRITE)).rejects.toMatchObject(refusal('EMFILE'))
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('gives the handle back when what follows the open fails', async () => {
    const { vfs, root, held } = await world((fs) => ({
      open: async (path, flags) => ({ ...await fs.open(path, flags), stat: async () => { throw Object.assign(new Error('no'), { code: 'internal' }) } })
    }))
    await writeFile(join(root, 'f'), 'x')
    await expect(open(vfs, '/f')).rejects.toThrow()
    expect(held()).toBe(0)
  })
})

describe('paths', () => {
  it('refuses .. and . after what is no folder', async () => {
    const { vfs } = await world()
    await put(vfs, '/file', 'x')
    await expect(vfs.stat('/', 'nothing/../file', true, undefined)).rejects.toMatchObject(refusal('ENOENT'))
    await expect(vfs.stat('/', 'file/../file', true, undefined)).rejects.toMatchObject(refusal('ENOTDIR'))
    await expect(open(vfs, 'file/.')).rejects.toMatchObject(refusal('ENOTDIR'))
    await expect(makeDirectory(vfs, undefined, '/', 'nothing/.')).rejects.toMatchObject(refusal('ENOENT'))
    await makeDirectory(vfs, undefined, '/', '/d')
    expect((await vfs.stat('/', 'd/../file', true, undefined)).size).toBe(1n)
  })

  it('does not show a program the folders the shim keeps, in any case of letters', async () => {
    const { vfs, root } = await world()
    await put(vfs, '/a', 'x')
    await makeSymlink(vfs, undefined, 'a', '/', '/l')
    for (const path of ['/.orivon-shim-links', '/.ORIVON-SHIM-ROOT', `/orivon/app/.orivon-shim-links/${entryNameFor('l')}`]) {
      await expect(vfs.stat('/', path, true, undefined)).rejects.toMatchObject(refusal('ENOENT'))
    }
    await expect(renamePath(vfs, undefined, '/', '/.orivon-shim-links', '/', '/gone')).rejects.toMatchObject(refusal('ENOENT'))
    expect(existsSync(join(root, LINK_DIR))).toBe(true)
  })

  it('refuses a link target past PATH_MAX', async () => {
    const { vfs } = await world()
    await expect(makeSymlink(vfs, undefined, 'x/'.repeat(2049), '/', '/l')).rejects.toMatchObject(refusal('ENAMETOOLONG'))
  })

  it('moves a working folder with its rename', async () => {
    const { vfs } = await world()
    await makeDirectory(vfs, undefined, '/', '/a')
    let cwd = '/orivon/app/a'
    vfs.onMoved = (moved) => { cwd = moved(cwd) }
    await renamePath(vfs, undefined, '/', '/a', '/', '/b')
    expect(cwd).toBe('/orivon/app/b')
  })
})

describe('the records of files', () => {
  it('forgets a file once it is closed, and removes thousands without looking through the rest', async () => {
    const { vfs } = await world()
    await put(vfs, '/f', 'x')
    expect(vfs.nodes.find('f')).toBeUndefined()
    for (let i = 0; i < 16_000; i++) vfs.nodes.of(`tree/folder/file${i}`)
    const started = performance.now()
    for (let i = 0; i < 16_000; i++) vfs.nodes.drop(`tree/folder/file${i}`)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

/** A call of a program that holds `file` as descriptor 3, with a memory of its own. */
function callWith (fs: StoreFs, file: (vfs: Vfs) => Promise<OpenFile> | OpenFile): { call: Call, view: DataView, start: () => Promise<Vfs> } {
  const memory = new WebAssembly.Memory({ initial: 2 })
  const guest = new GuestMemory()
  guest.bind(memory)
  let held: OpenFile | undefined
  const kernel = { options: { fs, fetchFile: async () => undefined }, processes: new Map() }
  const fds = { get: () => ({ file: held }), need: () => ({ file: held }) }
  const call = {
    kernel,
    memory: guest,
    fds,
    process: { fds, env: [], cwd: '/' },
    wait: async (_sources: unknown, check: () => unknown) => check()
  } as unknown as Call
  const start = async (): Promise<Vfs> => {
    const vfs = vfsFor(call.kernel)
    held = await file(vfs)
    return vfs
  }
  return { call, view: new DataView(memory.buffer), start }
}

describe('what the calls on an open file report', () => {
  it('lists an entry the broker refuses to describe, without its kind', async () => {
    const { disk: made } = await world()
    await made.orivon.fs.mkdir('d')
    await made.orivon.fs.writeFile('d/out', bytes('x'))
    const fs: StoreFs = Object.assign(Object.create(made.orivon.fs) as StoreFs, {
      stat: async (path: string) => {
        if (path === 'd/out') throw Object.assign(new Error('leads out'), { code: 'denied' })
        return await made.orivon.fs.stat(path)
      }
    })
    const { call, view, start } = callWith(fs, (vfs) => vfs.openDirectory('/d'))
    await start()
    const readdir = fileDescriptorCalls['fd_readdir'] as unknown as (...args: unknown[]) => Promise<number>
    expect(await readdir(call, 3, 1024, 4096, 0n, 0)).toBe(0)
    const names = new TextDecoder().decode(new Uint8Array(view.buffer, 1024, view.getUint32(0, true)))
    expect(names).toContain('out')
  })

  it('polls a regular file with the bytes left in it', async () => {
    const { vfs, disk: made } = await world()
    await put(vfs, '/f', '0123456789')
    const { call, view, start } = callWith(made.orivon.fs, async (other) => {
      const file = await open(other, '/f')
      await file.read(noCall, 4)
      return file
    })
    await start()
    // One subscription: read, on descriptor 3.
    view.setUint8(64 + 8, 1)
    view.setUint32(64 + 16, 3, true)
    await poll(call, 64, 256, 1, 0)
    expect(view.getBigUint64(256 + 16, true)).toBe(6n)
  })
})
