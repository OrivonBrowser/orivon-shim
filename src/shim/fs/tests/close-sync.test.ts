// `fs.closeSync` takes any descriptor. One with no blocking side (on a page) leaves the table at once and its handle
// closes behind the calls already started on it; one with a blocking side, in a Worker, closes it at once. This file runs the first on the page
// and in a Worker, over a real directory (tests/support/real-disk-fs.ts) where the bytes are the proof, and over fake
// handles where the order of the calls is.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { FileHandle } from '../../../contracts/handles.js'
import type { LentFile, NodeFileHandle as Handle } from '../handle.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Channel = 'none' | 'page' | 'worker'
type Coded = Error & { code?: string, syscall?: string }

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

/**
 * The shim's fs over a fresh directory, reached through no synchronous channel, through the page's (whose twin has no
 * `open`), or through a Worker's.
 */
async function load (channel: Channel): Promise<{ fs: Fs, disk: RealDiskFs }> {
  const made = await createRealDiskFs()
  disk = made
  const { open: _open, ...pageTwin } = made.syncFs
  const twin = channel === 'worker' ? made.syncFs : pageTwin
  ;(globalThis as GlobalWithOrivon).orivon = (channel === 'none' ? made.orivon : { ...made.orivon, [SYNCHRONOUS]: { fs: twin } }) as Orivon
  return { fs: await import('../fs.js'), disk: made }
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const later = async (ms = 20): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

async function open (fs: Fs, path: string, flags: string): Promise<number> {
  return await new Promise((resolve, reject) => { fs.open(path, flags, (error, fd) => { if (error !== null) reject(error); else resolve(fd as number) }) })
}

/** What the callback of each call that takes a descriptor says of `fd`. */
async function failuresOn (fs: Fs, fd: number): Promise<Record<string, Coded | null>> {
  const ask = async (run: (done: (error: Error | null) => void) => void): Promise<Coded | null> =>
    await new Promise((resolve) => { run((error) => { resolve(error as Coded | null) }) })
  return {
    read: await ask((done) => { fs.read(fd, new Uint8Array(1), 0, 1, 0, (error) => { done(error) }) }),
    write: await ask((done) => { fs.write(fd, bytes('x'), (error) => { done(error) }) }),
    writev: await ask((done) => { fs.writev(fd, [bytes('x')], (error) => { done(error) }) }),
    fstat: await ask((done) => { fs.fstat(fd, (error) => { done(error) }) }),
    ftruncate: await ask((done) => { fs.ftruncate(fd, 0, (error) => { done(error) }) }),
    fsync: await ask((done) => { fs.fsync(fd, (error) => { done(error) }) }),
    close: await ask((done) => { fs.close(fd, (error) => { done(error) }) })
  }
}

const channels: ReadonlyArray<[string, Channel]> = [
  ['with no synchronous channel', 'none'],
  ['on the page, whose channel has no open', 'page'],
  ['in a Worker, whose channel has open', 'worker']
]

describe.each(channels)('closeSync of a descriptor from fs.open, %s', (_name, channel) => {
  it('returns at once, leaves the descriptor EBADF for every call, and what was written before is on disk', async () => {
    const { fs, disk } = await load(channel)
    const fd = await open(fs, 'closed.txt', 'w')
    await new Promise<void>((resolve, reject) => { fs.write(fd, bytes('written before the close'), (error) => { if (error !== null) reject(error); else resolve() }) })
    expect(fs.closeSync(fd)).toBeUndefined()
    const failures = await failuresOn(fs, fd)
    for (const [call, failure] of Object.entries(failures)) expect([call, failure?.code]).toEqual([call, 'EBADF'])
    expect(failures.write?.syscall).toBe('write')
    expect(failures.close?.syscall).toBe('close')
    await later()
    expect(await disk.readRealFile('closed.txt')).toBe('written before the close')
  })

  it('is EBADF naming close for a descriptor it has already closed, and for one that never was', async () => {
    const { fs } = await load(channel)
    const fd = await open(fs, 'twice.txt', 'w')
    fs.closeSync(fd)
    for (const number of [fd, 99]) {
      expect(() => { fs.closeSync(number) }).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'close', message: 'EBADF: bad file descriptor, close' }))
    }
    await later()
  })

  it('writes what a started fs.write carries, even when the close comes before the write is answered', async () => {
    const { fs, disk } = await load(channel)
    const fd = await open(fs, 'racing.txt', 'w')
    const answer = new Promise<{ error: Error | null, written: number }>((resolve) => { fs.write(fd, bytes('racing write'), (error, written) => { resolve({ error, written }) }) })
    fs.closeSync(fd)
    expect(await answer).toEqual({ error: null, written: 12 })
    await later()
    expect(await disk.readRealFile('racing.txt')).toBe('racing write')
  })
})

describe('closeSync of a descriptor from fs.promises.open', () => {
  it('closes it at once, emits close on the handle once, and leaves the descriptor EBADF', async () => {
    const { fs } = await load('none')
    const handle = await fs.promises.open('promised.txt', 'w')
    let closes = 0
    handle.on('close', () => { closes++ })
    const { fd } = handle
    fs.closeSync(fd)
    expect(closes).toBe(1)
    expect((await failuresOn(fs, fd)).fstat?.code).toBe('EBADF')
    expect(closes).toBe(1)
    await later()
  })
})

describe('closeSync of a descriptor from fs.open, behind the calls already started on it', () => {
  /** A handle whose write waits to be released, recording the order of what the shim asks of it. */
  function gatedHandle (): { handle: FileHandle, events: string[], release: () => void, bytes: () => Uint8Array } {
    const fake = createFakeFileHandle()
    const events: string[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const handle: FileHandle = {
      ...fake.handle,
      write: async (options) => {
        events.push('write started')
        await gate
        const written = await fake.handle.write(options)
        events.push('write done')
        return written
      },
      close: async () => { events.push('close'); await fake.handle.close() }
    }
    return { handle, events, release, bytes: fake.bytes }
  }

  it('closes the handle only after the write started before it has finished', async () => {
    const gated = gatedHandle()
    ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: { open: async () => gated.handle } } as unknown as Orivon)
    const fs = await import('../fs.js')
    const fd = await open(fs, 'gated.txt', 'w')
    const answer = new Promise<{ error: Error | null, written: number }>((resolve) => { fs.write(fd, bytes('data'), (error, written) => { resolve({ error, written }) }) })
    await later(5)
    fs.closeSync(fd)
    expect((await failuresOn(fs, fd)).read?.code).toBe('EBADF')
    await later()
    expect(gated.events).toEqual(['write started'])
    gated.release()
    expect(await answer).toEqual({ error: null, written: 4 })
    await later()
    expect(gated.events).toEqual(['write started', 'write done', 'close'])
    expect(new TextDecoder().decode(gated.bytes())).toBe('data')
  })

  it('reports a close that fails as the process\'s uncaught exception, never as a throw of closeSync', async () => {
    const fake = createFakeFileHandle()
    const failing: FileHandle = {
      ...fake.handle,
      close: async () => { throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'internal', platformCode: 'EIO' }) }
    }
    ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: { open: async () => failing } } as unknown as Orivon)
    const fs = await import('../fs.js')
    const fd = await open(fs, 'failing.txt', 'w')
    const capture = await capturing(async () => {
      expect(() => { fs.closeSync(fd) }).not.toThrow()
      await later()
    })
    expectUncaught(capture, ['EIO: i/o error, close'])
  })
})

describe('closeSync of a descriptor from openSync', () => {
  it('still closes over the synchronous channel in a Worker, beside a descriptor from fs.open, and is EBADF for both afterwards', async () => {
    const { fs, disk } = await load('worker')
    const synchronous = fs.openSync('sync.txt', 'w')
    const asynchronous = await open(fs, 'async.txt', 'w')
    expect(fs.writeSync(synchronous, bytes('from openSync'))).toBe(13)
    fs.closeSync(synchronous)
    fs.closeSync(asynchronous)
    expect(() => fs.writeSync(synchronous, bytes('x'))).toThrow(expect.objectContaining({ code: 'EBADF' }))
    expect(() => { fs.closeSync(synchronous) }).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'close' }))
    expect(() => { fs.closeSync(asynchronous) }).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'close' }))
    await later()
    expect(await disk.readRealFile('sync.txt')).toBe('from openSync')
  })

  it('is closed by fs.close too, and is EBADF for closeSync afterwards', async () => {
    const { fs } = await load('worker')
    const synchronous = fs.openSync('sync.txt', 'w')
    expect(await new Promise((resolve) => { fs.close(synchronous, resolve) })).toBeNull()
    expect(() => { fs.closeSync(synchronous) }).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'close' }))
  })
})

describe('a file a child was given (child_process stdio)', () => {
  it('stays usable through its hold after closeSync, the descriptor gone, until the hold is let go', async () => {
    const { fs, disk } = await load('worker')
    const { openFiles } = await import('../open-files.js')
    const { NodeFileHandle } = await import('../handle.js')
    const fd = fs.openSync('lent.txt', 'w')
    const handle = openFiles.get(fd)!.handle
    const lent = NodeFileHandle.lend(handle)
    fs.closeSync(fd)
    expect(() => { fs.writeSync(fd, bytes('x')) }).toThrow(expect.objectContaining({ code: 'EBADF' }))
    await lent.write(bytes('after the close'), 0, 15)
    await expect(handle.write(bytes('x'))).rejects.toMatchObject({ code: 'EBADF' })
    lent.release()
    lent.release()
    await later()
    await expect(lent.write(bytes('x'), 0, 1)).rejects.toMatchObject({ code: 'EBADF' })
    expect(await disk.readRealFile('lent.txt')).toBe('after the close')
  })

  it.each(['none', 'worker'] as const)('is closed for its owner at once, by fs.close and by a FileHandle, while the child still writes (channel: %s)', async (channel) => {
    const { fs, disk } = await load(channel)
    const { openFiles } = await import('../open-files.js')
    const { NodeFileHandle } = await import('../handle.js')
    const lend = (fd: number): LentFile => NodeFileHandle.lend(openFiles.get(fd)!.handle)
    const fd = await open(fs, 'by-number.txt', 'as')
    const first = lend(fd)
    const started = new Promise((resolve) => { fs.write(fd, bytes('owner '), resolve) })
    expect(await new Promise((resolve) => { fs.close(fd, resolve) })).toBeNull()
    expect(await started).toBeNull()
    const promised = await fs.promises.open('by-handle.txt', 'w')
    const second = lend(promised.fd)
    await promised.close()
    await promised.close()
    expect(promised.fd).toBe(-1)
    await Promise.all([first.write(bytes('child'), 0, 5), second.write(bytes('child'), 0, 5)])
    first.release()
    second.release()
    expect([await disk.readRealFile('by-number.txt'), await disk.readRealFile('by-handle.txt')]).toEqual(['owner child', 'child'])
  })
})
