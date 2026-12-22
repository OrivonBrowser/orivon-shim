// How `copyFile`, `cp` and `cpSync` move the bytes and what they leave behind: a file goes over two handles a chunk at a
// time and is never held whole, a short read is not the end of the file, a copy that fails part way removes its destination
// as libuv does, and the times and the links of a copy are the shim's own (times.ts, links.ts). That the answers are Node's
// is copy-against-node.test.ts.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Buffer } from 'node:buffer'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { FileHandle } from '../../../contracts/handles.js'
import { createFakeDirectoryHandle } from '../../tests/support/fake-directory-handle.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
const SYNCHRONOUS = Symbol.for('orivon.synchronous')
const CHUNK = 1024 * 1024

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.restoreAllMocks()
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

async function load (withOpenInTwin = true) {
  disk = await createRealDiskFs()
  const twin = withOpenInTwin ? disk.syncFs : { ...disk.syncFs, open: undefined }
  ;(disk.orivon as unknown as Record<symbol, unknown>)[SYNCHRONOUS] = { fs: twin }
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
  const fs = await import('../fs.js')
  return { disk, fs, promises: fs.promises }
}

/** Every handle `orivon.fs.open` hands out, as `change` turns it: what a test needs to watch or break. */
function watchHandles (real: RealDiskFs, change: (handle: FileHandle, path: string, flags: string) => FileHandle): void {
  const open = real.orivon.fs.open.bind(real.orivon.fs)
  vi.spyOn(real.orivon.fs, 'open').mockImplementation(async (path, flags) => change(await open(path, flags), path, flags))
}

async function failure (promise: Promise<unknown>): Promise<Error & { code?: string, syscall?: string, path?: string, dest?: string }> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error('did not fail')
}

/** Whether two byte arrays are equal; `toEqual` walks a typed array of megabytes one element at a time, far too slowly. */
function sameBytes (actual: unknown, expected: Uint8Array): boolean {
  return Buffer.from(actual as Uint8Array).equals(Buffer.from(expected))
}

function bytesOf (size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  for (let at = 0; at < size; at++) bytes[at] = (at * 31 + (at >> 8)) & 255
  return bytes
}

describe('fs.promises.copyFile moves the bytes through handles', () => {
  it('copies a file of several chunks without reading or writing it whole', async () => {
    const { promises, disk: real } = await load()
    const bytes = bytesOf(CHUNK * 2 + 4097)
    await promises.writeFile('big.bin', bytes)
    const whole = [vi.spyOn(real.orivon.fs, 'readFile'), vi.spyOn(real.orivon.fs, 'writeFile')]
    const reads: Array<[number, number]> = []
    const writes: Array<[number, number]> = []
    watchHandles(real, (handle) => ({
      ...handle,
      read: async (call) => { reads.push([call.position, call.length]); return await handle.read(call) },
      write: async (call) => { writes.push([call.position, call.data.length]); return await handle.write(call) }
    }))
    await promises.copyFile('big.bin', 'copy.bin')
    // The shim's own mark that the site holds a large file (sync-agent.ts) is an empty write of its own.
    for (const spy of whole) expect(spy.mock.calls.filter(([path]) => !String(path).startsWith('.orivon-shim-'))).toEqual([])
    expect(sameBytes(await promises.readFile('copy.bin'), bytes)).toBe(true)
    expect(reads).toEqual([[0, CHUNK], [CHUNK, CHUNK], [CHUNK * 2, 4097]])
    expect(writes).toEqual(reads)
  })

  it('goes on after a short read: fewer bytes than asked is not the end of the file', async () => {
    const { promises, disk: real } = await load()
    const bytes = bytesOf(100_000)
    await promises.writeFile('a.bin', bytes)
    watchHandles(real, (handle) => ({ ...handle, read: async (call) => await handle.read({ ...call, length: Math.min(call.length, 7000) }) }))
    await promises.copyFile('a.bin', 'b.bin')
    expect(sameBytes(await promises.readFile('b.bin'), bytes)).toBe(true)
  })

  it('copies an empty file, and opens no handle to read it', async () => {
    const { promises, disk: real } = await load()
    await promises.writeFile('empty', '')
    const reads: number[] = []
    watchHandles(real, (handle) => ({ ...handle, read: async (call) => { reads.push(call.length); return await handle.read(call) } }))
    await promises.copyFile('empty', 'empty-copy')
    expect((await promises.stat('empty-copy')).size).toBe(0)
    expect(reads).toEqual([])
  })

  it('removes the destination when the copy fails part way, the one that was there before included, as Node does', async () => {
    const { promises, disk: real } = await load()
    await promises.writeFile('a.bin', bytesOf(CHUNK * 2))
    await promises.writeFile('b.bin', 'what was there')
    let writes = 0
    watchHandles(real, (handle) => ({
      ...handle,
      write: async (call) => {
        if (++writes === 2) throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'internal', platformCode: 'ENOSPC' })
        return await handle.write(call)
      }
    }))
    const error = await failure(promises.copyFile('a.bin', 'b.bin'))
    expect(error).toMatchObject({ code: 'ENOSPC', syscall: 'copyfile', path: 'a.bin', dest: 'b.bin' })
    expect(error.message).toBe("ENOSPC: no space left on device, copyfile 'a.bin' -> 'b.bin'")
    expect(await real.existsOnDisk('b.bin')).toBe(false)
    expect(await real.existsOnDisk('a.bin')).toBe(true)
  })

  it('leaves a destination alone when it fails before it opened it', async () => {
    const { promises, disk: real } = await load()
    await promises.writeFile('b.bin', 'what was there')
    expect(await failure(promises.copyFile('missing.bin', 'b.bin'))).toMatchObject({ code: 'ENOENT', syscall: 'copyfile', path: 'missing.bin', dest: 'b.bin' })
    expect(await failure(promises.copyFile('b.bin', 'b.bin', 1))).toMatchObject({ code: 'EEXIST' })
    expect(await real.readRealFile('b.bin')).toBe('what was there')
  })

  it('copyFile onto a file that has times set gives the copy the time of the copy, not the times the old file had', async () => {
    const { promises } = await load()
    await promises.writeFile('a.txt', 'new')
    await promises.writeFile('b.txt', 'old')
    await promises.utimes('b.txt', 1_000_000, 2_000_000)
    expect((await promises.stat('b.txt')).mtimeMs).toBe(2_000_000_000)
    await promises.copyFile('a.txt', 'b.txt')
    expect(Math.abs((await promises.stat('b.txt')).mtimeMs - Date.now())).toBeLessThan(60_000)
  })
})

describe('fs.cp keeps what Node keeps', () => {
  it('preserveTimestamps gives each file the access and modification time of its source, and a folder none', async () => {
    const { promises } = await load()
    await promises.mkdir('src/sub', { recursive: true })
    await promises.writeFile('src/a.txt', 'a')
    await promises.writeFile('src/sub/b.txt', 'b')
    await promises.utimes('src/a.txt', 1_600_000_000.25, 1_500_000_000.5)
    await promises.utimes('src/sub/b.txt', 1_610_000_000, 1_510_000_000)
    await promises.utimes('src/sub', 1_620_000_000, 1_520_000_000)
    await promises.cp('src', 'dst', { recursive: true, preserveTimestamps: true })
    const [a, b, folder] = [await promises.stat('dst/a.txt'), await promises.stat('dst/sub/b.txt'), await promises.stat('dst/sub')]
    expect([a.atimeMs, a.mtimeMs]).toEqual([1_600_000_000_250, 1_500_000_000_500])
    expect([b.atimeMs, b.mtimeMs]).toEqual([1_610_000_000_000, 1_510_000_000_000])
    expect(folder.mtimeMs).not.toBe(1_520_000_000_000)
  })

  it('copies a link as a link whose target is resolved against its folder, or kept as written with verbatimSymlinks', async () => {
    const { promises } = await load()
    await promises.mkdir('d')
    await promises.writeFile('d/real.txt', 'target')
    await promises.symlink('real.txt', 'd/lnk')
    await promises.cp('d/lnk', 'copy-lnk')
    await promises.cp('d/lnk', 'verbatim-lnk', { verbatimSymlinks: true })
    await promises.cp('d/lnk', 'followed', { dereference: true })
    expect(await promises.readlink('copy-lnk')).toBe(`${VIRTUAL_ROOT}/d/real.txt`)
    expect(await promises.readlink('verbatim-lnk')).toBe('real.txt')
    expect((await promises.lstat('followed')).isFile()).toBe(true)
    expect(await promises.readFile('copy-lnk', 'utf8')).toBe('target')
  })

  it('replaces a file that is there with force, and unlinks it before it copies, so a link there is replaced and not written through', async () => {
    const { promises } = await load()
    await promises.writeFile('a.txt', 'new')
    await promises.writeFile('real.txt', 'untouched')
    await promises.symlink('real.txt', 'lnk')
    await promises.cp('a.txt', 'lnk')
    expect((await promises.lstat('lnk')).isSymbolicLink()).toBe(false)
    expect(await promises.readFile('lnk', 'utf8')).toBe('new')
    expect(await promises.readFile('real.txt', 'utf8')).toBe('untouched')
  })

  it('checks its options as Node does, named by key, before it looks at a path', async () => {
    const { promises } = await load()
    await promises.writeFile('a.txt', 'a')
    expect(await failure(promises.cp('missing', 'x', { recursive: undefined } as never))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    expect(await failure(promises.cp('missing', 'x', { dereference: true, verbatimSymlinks: true }))).toMatchObject({ code: 'ERR_INCOMPATIBLE_OPTION_PAIR' })
    expect(await failure(promises.cp('missing', 'x', { mode: 1.5 }))).toMatchObject({ code: 'ERR_OUT_OF_RANGE', message: 'The value of "mode" is out of range. It must be an integer. Received 1.5' })
    expect(await failure(promises.cp('missing', 'x'))).toMatchObject({ code: 'ENOENT', syscall: 'lstat', path: 'missing' })
  })

  it('is a SystemError with the call in `info`, as Node raises it', async () => {
    const { promises } = await load()
    await promises.mkdir('src')
    const error = await failure(promises.cp('src', 'dst')) as Error & { info?: unknown, errno?: number }
    expect(error.name).toBe('SystemError')
    expect(error.errno).toBe(21)
    expect(error.info).toEqual({ message: 'src is a directory (not copied)', path: 'src', syscall: 'cp', errno: 21, code: 'EISDIR' })
    expect(Object.keys(error)).toEqual(['code', 'info', 'errno', 'syscall', 'path'])
  })
})

describe('the callback forms check their arguments in Node\'s order', () => {
  it('copyFile: the paths, then the callback, then the mode, which a lone argument that is not a function is', async () => {
    const { fs } = await load()
    const call = fs.copyFile as unknown as (...args: unknown[]) => void
    expect(() => call(5, 'x', 99)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: expect.stringContaining('"src"') }))
    expect(() => call('a', undefined, () => {})).toThrow(expect.objectContaining({ message: expect.stringContaining('"dest"') }))
    expect(() => call('a', 'x', 'nope')).toThrow(expect.objectContaining({ message: expect.stringContaining('"cb"') }))
    expect(() => call('a', 'x', 99, () => {})).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE', message: 'mode is out of range: >= 0 && <= 7' }))
  })

  it('cp: the callback is the second or the third argument, and options are checked before the paths', async () => {
    const { fs, promises } = await load()
    await promises.writeFile('a.txt', 'a')
    const call = fs.cp as unknown as (...args: unknown[]) => void
    expect(() => call('a.txt', 'b.txt')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: expect.stringContaining('"cb"') }))
    expect(await new Promise<Error | null>((resolve) => { call('a.txt', 'b.txt', undefined, resolve) })).toBeNull()
    expect(await new Promise<Error | null>((resolve) => { call('a.txt', 'b.txt', resolve) })).toBeNull()
    expect(await promises.readFile('b.txt', 'utf8')).toBe('a')
    expect(await new Promise<Error | null>((resolve) => { call('a.txt', 'c.txt', { force: false }, resolve) })).toBeNull()
  })
})

describe('fs.copyFileSync and fs.cpSync', () => {
  it('stream a file through the Worker twin\'s handles, and read and write it whole over the page\'s, which has none', async () => {
    for (const worker of [true, false]) {
      const { fs, promises, disk: real } = await load(worker)
      const bytes = bytesOf(CHUNK + 10)
      await promises.writeFile('a.bin', bytes)
      const handles: string[] = []
      const open = real.syncFs.open
      real.syncFs.open = (path, flags) => { handles.push(`${path} ${flags}`); return open(path, flags) }
      fs.copyFileSync('a.bin', 'b.bin')
      fs.cpSync('a.bin', 'c.bin')
      expect(sameBytes(await promises.readFile('b.bin'), bytes)).toBe(true)
      expect(sameBytes(await promises.readFile('c.bin'), bytes)).toBe(true)
      expect(handles).toEqual(worker ? ['a.bin r', 'b.bin w', 'a.bin r', 'c.bin w'] : [])
      await disk?.cleanup()
      vi.resetModules()
    }
  })

  it('refuse a copy that fails part way as copyFile does: the destination is removed, and a folder source is EISDIR', async () => {
    const { fs, promises, disk: real } = await load()
    await promises.mkdir('src')
    await promises.writeFile('b.txt', 'old')
    expect(() => fs.copyFileSync('src', 'b.txt')).toThrow(expect.objectContaining({ code: 'EISDIR', syscall: 'copyfile', path: 'src', dest: 'b.txt' }))
    expect(await real.existsOnDisk('b.txt')).toBe(false)
  })

  it('cpSync copies a tree, and leaves a picked path to the asynchronous calls (ENOSYS)', async () => {
    const { fs, promises } = await load()
    await promises.mkdir('src/sub', { recursive: true })
    await promises.writeFile('src/sub/f.txt', 'deep')
    fs.cpSync('src', 'dst', { recursive: true })
    expect(await promises.readFile('dst/sub/f.txt', 'utf8')).toBe('deep')
    const registry = await import('../../../shim-electron/picked-paths.js')
    const picked = registry.registerPickedDirectory(createFakeDirectoryHandle().handle)
    expect(() => fs.cpSync(picked, 'x', { recursive: true })).toThrow(expect.objectContaining({ code: 'ENOSYS' }))
    expect(() => fs.cpSync('src', `${picked}/x`, { recursive: true })).toThrow(expect.objectContaining({ code: 'ENOSYS' }))
  })

  it('cpSync with no synchronous channel names itself in the refusal', async () => {
    disk = await createRealDiskFs()
    ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: disk.orivon.fs } as unknown as Orivon)
    const fs = await import('../fs.js')
    expect(() => fs.cpSync('a', 'b')).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED', message: expect.stringContaining('fs.cpSync') }))
  })
})
