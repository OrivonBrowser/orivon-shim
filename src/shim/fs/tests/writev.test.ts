// `fs.writev`, `fs.writevSync` and `FileHandle#writev` against a real directory (tests/support/real-disk-fs.ts): the
// views go in as one positional write through the path `fs.write` takes, so the proof is in the bytes on disk, in where
// the descriptor's cursor stands afterwards, and in what the callback is told. Node's own answers for the same calls
// are the ones written here (measured on Node 24).

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Coded = Error & { code?: string, syscall?: string }

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

/** The shim's fs over a fresh directory; `withTwin` adds the Worker's synchronous channel over the same directory. */
async function load (withTwin = false): Promise<{ fs: Fs, disk: RealDiskFs }> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = (withTwin ? { ...made.orivon, [SYNCHRONOUS]: { fs: made.syncFs } } : made.orivon) as Orivon
  return { fs: await import('../fs.js'), disk: made }
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

async function open (fs: Fs, path: string, flags: string): Promise<number> {
  return await new Promise((resolve, reject) => { fs.open(path, flags, (error, fd) => { if (error !== null) reject(error); else resolve(fd as number) }) })
}

async function write (fs: Fs, fd: number, data: Uint8Array): Promise<number> {
  return await new Promise((resolve, reject) => { fs.write(fd, data, (error, written) => { if (error !== null) reject(error); else resolve(written) }) })
}

interface WritevAnswer { error: Coded | null, written: number, buffers: readonly ArrayBufferView[] }

async function writev (fs: Fs, fd: number, buffers: readonly ArrayBufferView[], position?: number | null): Promise<WritevAnswer> {
  return await new Promise((resolve) => {
    const done = (error: Error | null, written: number, list: readonly ArrayBufferView[]): void => { resolve({ error: error as Coded | null, written, buffers: list }) }
    if (position === undefined) fs.writev(fd, buffers, done)
    else fs.writev(fd, buffers, position, done)
  })
}

async function close (fs: Fs, fd: number): Promise<void> {
  await new Promise<void>((resolve, reject) => { fs.close(fd, (error) => { if (error !== null) reject(error); else resolve() }) })
}

describe('fs.writev', () => {
  it('writes the views in order at a position, as one write, and calls back with the total and the same array', async () => {
    const { fs, disk } = await load()
    const fd = await open(fs, 'at.txt', 'w+')
    await write(fs, fd, bytes('0123456789'))
    const buffers = [bytes('AB'), bytes('CD')]
    const answer = await writev(fs, fd, buffers, 3)
    expect(answer.error).toBeNull()
    expect(answer.written).toBe(4)
    expect(answer.buffers).toBe(buffers)
    await close(fs, fd)
    expect(await disk.readRealFile('at.txt')).toBe('012ABCD789')
  })

  it('writes at the descriptor\'s cursor when the position is missing, null or not a number, and moves it; an explicit position leaves it where it was', async () => {
    const { fs, disk } = await load()
    const fd = await open(fs, 'cursor.txt', 'w+')
    await write(fs, fd, bytes('ab'))
    expect((await writev(fs, fd, [bytes('c'), bytes('d')])).written).toBe(2)
    expect((await writev(fs, fd, [bytes('e')], null)).written).toBe(1)
    expect((await writev(fs, fd, [bytes('X')], 0)).written).toBe(1)
    expect((await writev(fs, fd, [bytes('f')])).written).toBe(1)
    await new Promise<void>((resolve) => {
      ;(fs.writev as unknown as (...args: unknown[]) => void)(fd, [bytes('g')], 'not a position', () => { resolve() })
    })
    await close(fs, fd)
    expect(await disk.readRealFile('cursor.txt')).toBe('Xbcdefg')
  })

  it('writes the bytes of a typed array or a DataView, not its elements, from where the view starts', async () => {
    const { fs, disk } = await load()
    const fd = await open(fs, 'views.txt', 'w+')
    const words = new Uint16Array([0x4241])
    const shared = new Uint8Array([90, 68, 69, 90])
    const answer = await writev(fs, fd, [words, new DataView(shared.buffer, 1, 2), bytes('F')])
    expect(answer.written).toBe(5)
    await close(fs, fd)
    expect(await disk.readRealFile('views.txt')).toBe('ABDEF')
  })

  it('is asynchronous and tells an unknown descriptor EBADF naming write, with 0 bytes and the array', async () => {
    const { fs } = await load()
    const buffers = [bytes('x')]
    let early = false
    const answer = await new Promise<WritevAnswer>((resolve) => {
      let sync = true
      fs.writev(99, buffers, (error, written, list) => { early = sync; resolve({ error: error as Coded, written, buffers: list }) })
      sync = false
    })
    expect(early).toBe(false)
    expect(answer.error).toMatchObject({ code: 'EBADF', syscall: 'write', message: 'EBADF: bad file descriptor, write' })
    expect(answer.written).toBe(0)
    expect(answer.buffers).toBe(buffers)
  })

  it('tells a failed write the same way: the error, 0 bytes and the array', async () => {
    const { fs, disk } = await load()
    await disk.orivon.fs.writeFile('readonly.txt', bytes('data'))
    const fd = await open(fs, 'readonly.txt', 'r')
    const buffers = [bytes('x')]
    const answer = await writev(fs, fd, buffers)
    expect(answer.error).toMatchObject({ code: 'EBADF', syscall: 'write' })
    expect(answer.written).toBe(0)
    expect(answer.buffers).toBe(buffers)
  })

  it('refuses what Node refuses before it does anything, in Node\'s words', async () => {
    const { fs } = await load()
    const fd = await open(fs, 'v.txt', 'w+')
    const done = (): void => {}
    const writevOf = fs.writev as unknown as (...args: unknown[]) => void
    expect(() => { writevOf(fd, 'nope', done) }).toThrow(expect.objectContaining({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "buffers" argument must be an ArrayBufferView[]. Received type string (\'nope\')'
    }))
    expect(() => { writevOf(fd, [bytes('a'), 'b'], done) }).toThrow(expect.objectContaining({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "buffers" argument must be an ArrayBufferView[]. Received an instance of Array'
    }))
    expect(() => { writevOf(fd, [bytes('a')]) }).toThrow(expect.objectContaining({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "cb" argument must be of type function. Received undefined'
    }))
    expect(() => { writevOf(fd, [bytes('a')], 1, 5) }).toThrow(expect.objectContaining({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "cb" argument must be of type function. Received type number (5)'
    }))
    expect(() => { writevOf('x', [bytes('a')], done) }).toThrow(expect.objectContaining({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "fd" argument must be of type number. Received type string (\'x\')'
    }))
    expect(() => { writevOf(-1, [bytes('a')], done) }).toThrow(expect.objectContaining({
      code: 'ERR_OUT_OF_RANGE', message: 'The value of "fd" is out of range. It must be >= 0 && <= 2147483647. Received -1'
    }))
  })
})

describe('FileHandle#writev', () => {
  it('resolves { bytesWritten, buffers } with the same array, writes at a position, and at the cursor otherwise', async () => {
    const { fs, disk } = await load()
    const handle = await fs.promises.open('handle.txt', 'w+')
    const first = [bytes('ab'), bytes('c')]
    const result = await handle.writev(first)
    expect(result.bytesWritten).toBe(3)
    expect(result.buffers).toBe(first)
    await handle.writev([bytes('Z')], 0)
    await handle.writev([bytes('d')], null)
    await handle.close()
    expect(await disk.readRealFile('handle.txt')).toBe('Zbcd')
  })

  it('rejects a non-array in Node\'s words', async () => {
    const { fs } = await load()
    const handle = await fs.promises.open('reject.txt', 'w+')
    await expect(handle.writev('s' as unknown as ArrayBufferView[])).rejects.toMatchObject({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "buffers" argument must be an ArrayBufferView[]. Received type string (\'s\')'
    })
    await handle.close()
  })

  it('shares the cursor with fs.writev on the same descriptor', async () => {
    const { fs, disk } = await load()
    const handle = await fs.promises.open('shared.txt', 'w+')
    await handle.writev([bytes('12')])
    expect((await writev(fs, handle.fd, [bytes('34')])).written).toBe(2)
    await handle.writev([bytes('56')])
    await handle.close()
    expect(await disk.readRealFile('shared.txt')).toBe('123456')
  })
})

describe('fs.writevSync, in a Worker\'s synchronous channel', () => {
  it('writes at a position and at the cursor, returns the total, and the bytes are on disk', async () => {
    const { fs, disk } = await load(true)
    const fd = fs.openSync('sync.txt', 'w+')
    expect(fs.writeSync(fd, bytes('0123456789'))).toBe(10)
    expect(fs.writevSync(fd, [bytes('AB'), bytes('CD')], 3)).toBe(4)
    expect(fs.writevSync(fd, [bytes('xy'), new Uint16Array([0x4443])])).toBe(4)
    expect(fs.writevSync(fd, [bytes('Z')], null)).toBe(1)
    expect(fs.writevSync(fd, [])).toBe(0)
    fs.closeSync(fd)
    expect(await disk.readRealFile('sync.txt')).toBe('012ABCD789xyCDZ')
  })

  it('is EBADF naming write for an unknown descriptor, as writeSync is, and writes to one that fs.open made', async () => {
    const { fs, disk } = await load(true)
    expect(() => fs.writevSync(99, [bytes('x')])).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'write' }))
    expect(() => fs.writeSync(99, bytes('x'))).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'write' }))
    const asynchronous = await open(fs, 'async.txt', 'w+')
    expect(fs.writevSync(asynchronous, [bytes('a'), bytes('b')])).toBe(2)
    expect(fs.writeSync(asynchronous, bytes('c'))).toBe(1)
    await close(fs, asynchronous)
    expect(await disk.readRealFile('async.txt')).toBe('abc')
  })

  it('refuses a non-array and a bad descriptor argument in Node\'s words', async () => {
    const { fs } = await load(true)
    const writevSync = fs.writevSync as unknown as (...args: unknown[]) => number
    expect(() => writevSync(4, 'x')).toThrow(expect.objectContaining({
      code: 'ERR_INVALID_ARG_TYPE', message: 'The "buffers" argument must be an ArrayBufferView[]. Received type string (\'x\')'
    }))
    expect(() => writevSync('4', [])).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('refuses where writeSync refuses: with no channel there is no descriptor, so it is EBADF', async () => {
    const { fs } = await load()
    expect(() => fs.openSync('f', 'w+')).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED', api: 'fs.openSync' }))
    expect(() => fs.writevSync(4, [bytes('x')])).toThrow(expect.objectContaining({ code: 'EBADF' }))
    expect(() => fs.writeSync(4, bytes('x'))).toThrow(expect.objectContaining({ code: 'EBADF' }))
  })
})
