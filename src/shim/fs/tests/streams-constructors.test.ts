// `fs.ReadStream`, `fs.WriteStream`, `fs.FileReadStream` and `fs.FileWriteStream` as constructors, against a real
// directory (tests/support/real-disk-fs.ts) and beside Node's own. What a caller does with them is the point: graceful-fs
// (and fs-extra, which is built on it) takes `fs.ReadStream`, subclasses it by `Object.create(ReadStream.prototype)`, replaces
// `open()` and starts the base with `ReadStream.apply(this, arguments)`; an ES `class` may extend them too. Each pattern is
// run here as those packages write it, and the order of the events, the fields and the errors of a bad argument are held to Node's.

import * as nodeFs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
/** An event emitter as the tests use it, from either side. */
interface Emitter { on: (name: string, listener: (...args: any[]) => void) => unknown, once: (name: string, listener: (...args: any[]) => void) => unknown }
/** A stream of a subclass the tests write: the members it is given are the ones the test sets. */
type AnyStream = Emitter & Record<string, any>
interface Subclassable { new (path: string, options?: object): AnyStream }

const CONTENT = 'hello world, this is a file of some length'
let disk: RealDiskFs | undefined
let beside: string | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  if (beside !== undefined) rmSync(beside, { recursive: true, force: true })
  beside = undefined
})

/** The shim's fs over a fresh directory, and a real one beside it, both holding `r.txt`. `real` is Node's path to the file in the second. */
async function load (): Promise<{ fs: Fs, disk: RealDiskFs, real: string, besideDir: string }> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = made.orivon
  await made.orivon.fs.writeFile('r.txt', new TextEncoder().encode(CONTENT))
  beside = mkdtempSync(join(tmpdir(), 'streams-beside-'))
  writeFileSync(join(beside, 'r.txt'), CONTENT)
  return { fs: await import('../fs.js'), disk: made, real: join(beside, 'r.txt'), besideDir: beside }
}

function outcome (call: () => unknown): unknown {
  try {
    call()
    return 'no error'
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    return { code, message }
  }
}

/** The events of a stream, in order, until its 'close'; 'data' as its text and 'error' as its message. */
async function eventsOf (stream: Emitter & { destroy?: () => void }, names: readonly string[]): Promise<string[]> {
  const log: string[] = []
  for (const name of names) {
    stream.on(name, (value?: unknown) => {
      if (name === 'data') log.push(`data:${String(value)}`)
      else if (name === 'error') log.push(`error:${(value as { code?: string }).code ?? (value as Error).message}`)
      else if (name === 'open') log.push(`open:${typeof value}`)
      else log.push(name)
    })
  }
  await new Promise<void>((resolve) => { stream.on('close', () => { resolve() }) })
  return log
}

/** Destroys a stream and waits for its 'close': the file it was opening is open and closed again before the test ends. */
async function destroyed (stream: { destroy: () => unknown, once: Emitter['once'] }): Promise<void> {
  await new Promise<void>((resolve) => { stream.once('close', () => { resolve() }); stream.destroy() })
}

const READ_EVENTS = ['open', 'ready', 'data', 'end', 'error', 'close']
const WRITE_EVENTS = ['open', 'ready', 'finish', 'error', 'close']

describe('the four classes as exports', () => {
  it('are functions, FileReadStream and FileWriteStream being the same objects as ReadStream and WriteStream, as in Node', async () => {
    const { fs } = await load()
    for (const name of ['ReadStream', 'WriteStream', 'FileReadStream', 'FileWriteStream'] as const) {
      expect(typeof fs[name], name).toBe('function')
      expect(typeof (nodeFs as unknown as Record<string, unknown>)[name], name).toBe('function')
      expect((fs.default as unknown as Record<string, unknown>)[name], name).toBe(fs[name])
    }
    expect(fs.FileReadStream).toBe(fs.ReadStream)
    expect(fs.FileWriteStream).toBe(fs.WriteStream)
    expect((nodeFs as unknown as Record<string, unknown>).FileReadStream).toBe(nodeFs.ReadStream)
    expect([fs.ReadStream.name, fs.WriteStream.name]).toEqual([nodeFs.ReadStream.name, nodeFs.WriteStream.name])
    expect([fs.ReadStream.length, fs.WriteStream.length]).toEqual([nodeFs.ReadStream.length, nodeFs.WriteStream.length])
  })

  it('derive from the page\'s Readable and Writable: an instance has their methods and what fs.createReadStream returns is an instance', async () => {
    const { fs } = await load()
    const read = fs.createReadStream('r.txt')
    expect(read).toBeInstanceOf(fs.ReadStream)
    expect(typeof read.pipe).toBe('function')
    expect(typeof read.setEncoding).toBe('function')
    expect(Object.getPrototypeOf(fs.ReadStream.prototype).constructor.name).toBe('Readable')
    const write = fs.createWriteStream('w.txt')
    expect(write).toBeInstanceOf(fs.WriteStream)
    expect(typeof write.cork).toBe('function')
    expect(Object.getPrototypeOf(fs.WriteStream.prototype).constructor.name).toBe('Writable')
    await destroyed(read)
    await destroyed(write)
  })

  it('may be called without new, as Node\'s may, and answer the stream', async () => {
    const { fs } = await load()
    const called = (fs.ReadStream as unknown as (path: string) => unknown)('r.txt')
    expect(called).toBeInstanceOf(fs.ReadStream)
    const written = (fs.WriteStream as unknown as (path: string) => unknown)('w.txt')
    expect(written).toBeInstanceOf(fs.WriteStream)
    await destroyed(called as Parameters<typeof destroyed>[0])
    await destroyed(written as Parameters<typeof destroyed>[0])
  })
})

describe('what a stream says of itself, beside Node\'s', () => {
  it('has the fields Node\'s has, with their values, before and after the file is open', async () => {
    const { fs, real } = await load()
    const fieldsOf = (stream: Record<string, unknown>): unknown => ({
      fd: typeof stream.fd, path: stream.path, flags: stream.flags, mode: stream.mode, start: stream.start, end: stream.end, pos: stream.pos,
      bytesRead: stream.bytesRead, autoClose: stream.autoClose, pending: stream.pending
    })
    const ours = fs.createReadStream('r.txt', { start: 2, end: 5, flags: 'r', mode: 0o600 }) as unknown as Record<string, unknown>
    const theirs = nodeFs.createReadStream(real, { start: 2, end: 5, flags: 'r', mode: 0o600 }) as unknown as Record<string, unknown>
    expect({ ...(fieldsOf(ours) as object), path: 'p' }).toEqual({ ...(fieldsOf(theirs) as object), path: 'p' })
    expect(ours.path).toBe('r.txt')
    const finishedOurs = eventsOf(ours as unknown as Emitter, READ_EVENTS)
    const finishedTheirs = eventsOf(theirs as unknown as Emitter, READ_EVENTS)
    await Promise.all([finishedOurs, finishedTheirs])
    expect(await finishedOurs).toEqual(await finishedTheirs)
    expect({ ...(fieldsOf(ours) as object), path: 'p' }).toEqual({ ...(fieldsOf(theirs) as object), path: 'p' })
    expect([ours.fd, ours.bytesRead, ours.pending]).toEqual([null, 4, true])
  })

  it('has the fields of a write stream, and counts the bytes it wrote', async () => {
    const { fs, disk, besideDir } = await load()
    const ours = fs.createWriteStream('w.txt', { start: 0, flags: 'w' }) as unknown as Record<string, unknown> & Emitter & { end: (data?: string) => void }
    const theirs = nodeFs.createWriteStream(join(besideDir, 'w.txt'), { start: 0, flags: 'w' }) as unknown as Record<string, unknown> & Emitter & { end: (data?: string) => void }
    for (const stream of [ours, theirs]) stream.end('abcdef')
    const [oursLog, theirsLog] = await Promise.all([eventsOf(ours, WRITE_EVENTS), eventsOf(theirs, WRITE_EVENTS)])
    expect(oursLog).toEqual(theirsLog)
    expect([ours.bytesWritten, ours.pos, ours.fd, ours.pending, ours.flush]).toEqual([theirs.bytesWritten, theirs.pos, theirs.fd, theirs.pending, theirs.flush])
    expect(await disk.readRealFile('w.txt')).toBe('abcdef')
  })

  it('emits the same events in the same order as Node\'s: open, ready, data, end, close; and open, ready, finish, close', async () => {
    const { fs, real, besideDir } = await load()
    const ours = await eventsOf(fs.createReadStream('r.txt', { encoding: 'utf8' }) as unknown as Emitter, READ_EVENTS)
    const theirs = await eventsOf(nodeFs.createReadStream(real, { encoding: 'utf8' }) as unknown as Emitter, READ_EVENTS)
    expect(ours).toEqual(theirs)
    expect(ours).toEqual(['open:number', 'ready', `data:${CONTENT}`, 'end', 'close'])
    const writing = async (create: () => Emitter & { end: (data?: string) => void }): Promise<string[]> => {
      const stream = create()
      stream.end('x')
      return await eventsOf(stream, WRITE_EVENTS)
    }
    expect(await writing(() => fs.createWriteStream('e.txt') as never)).toEqual(await writing(() => nodeFs.createWriteStream(join(besideDir, 'e.txt')) as never))
  })

  it('fails a missing file as Node\'s does: one error with its code, then close', async () => {
    const { fs, besideDir } = await load()
    const ours = await eventsOf(fs.createReadStream('missing.txt') as unknown as Emitter, READ_EVENTS)
    const theirs = await eventsOf(nodeFs.createReadStream(join(besideDir, 'missing.txt')) as unknown as Emitter, READ_EVENTS)
    expect(ours).toEqual(theirs)
    expect(ours).toEqual(['error:ENOENT', 'close'])
  })
})

describe('the arguments of a constructor, beside Node\'s', () => {
  const READ_BAD: Array<[string, unknown[]]> = [
    ['no path', []],
    ['a number as the path', [5]],
    ['a path and a number as options', ['r.txt', 5]],
    ['start as a string', ['r.txt', { start: '1' }]],
    ['start as a fraction', ['r.txt', { start: 1.5 }]],
    ['start below zero', ['r.txt', { start: -1 }]],
    ['end as a string', ['r.txt', { end: 'x' }]],
    ['end below zero', ['r.txt', { end: -1 }]],
    ['start above end', ['r.txt', { start: 5, end: 2 }]],
    ['fd as a string', [null, { fd: 'x' }]],
    ['fd as a fraction', [null, { fd: 1.5 }]],
    ['fd below zero', [null, { fd: -1 }]]
  ]

  it('a ReadStream refuses a bad argument with Node\'s error', async () => {
    const { fs, real } = await load()
    for (const [label, args] of READ_BAD) {
      const forReal = args.map((arg) => arg === 'r.txt' ? real : arg)
      const theirs = outcome(() => new (nodeFs.ReadStream as unknown as new (...a: unknown[]) => unknown)(...forReal))
      expect(theirs, label).not.toBe('no error')
      expect(outcome(() => new (fs.ReadStream as unknown as new (...a: unknown[]) => unknown)(...args)), label).toEqual(theirs)
    }
  })

  const WRITE_BAD: Array<[string, unknown[]]> = [
    ['no path', []],
    ['a number as the path', [5]],
    ['start as a string', ['w.txt', { start: '1' }]],
    ['start below zero', ['w.txt', { start: -1 }]],
    ['flush as a string', ['w.txt', { flush: 'yes' }]],
    ['fd as a string', [null, { fd: 'x' }]]
  ]

  it('a WriteStream refuses a bad argument with Node\'s error', async () => {
    const { fs, besideDir } = await load()
    for (const [label, args] of WRITE_BAD) {
      const forReal = args.map((arg) => arg === 'w.txt' ? join(besideDir, 'w.txt') : arg)
      const theirs = outcome(() => new (nodeFs.WriteStream as unknown as new (...a: unknown[]) => unknown)(...forReal))
      expect(theirs, label).not.toBe('no error')
      expect(outcome(() => new (fs.WriteStream as unknown as new (...a: unknown[]) => unknown)(...args)), label).toEqual(theirs)
    }
  })
})

describe('start, end and the options, on the bytes', () => {
  it('reads from start to end inclusive, and a write at start lands there on a file opened to keep its bytes', async () => {
    const { fs, disk } = await load()
    const text = await new Promise<string>((resolve, reject) => {
      let out = ''
      fs.createReadStream('r.txt', { start: 6, end: 10, encoding: 'utf8' }).on('data', (chunk) => { out += chunk }).on('end', () => { resolve(out) }).on('error', reject)
    })
    expect(text).toBe('world')
    const write = fs.createWriteStream('r.txt', { flags: 'r+', start: 6 })
    await new Promise<void>((resolve) => { write.on('close', () => { resolve() }); write.end('WORLD') })
    expect(await disk.readRealFile('r.txt')).toBe(`hello WORLD${CONTENT.slice(11)}`)
  })

  it('writes every chunk at the end of a file opened to append, whatever start says', async () => {
    const { fs, disk } = await load()
    const write = fs.createWriteStream('r.txt', { flags: 'a', start: 0 })
    await new Promise<void>((resolve) => { write.on('close', () => { resolve() }); write.write('<'); write.end('>') })
    expect(await disk.readRealFile('r.txt')).toBe(`${CONTENT}<>`)
  })

  it('reads and writes a descriptor of fs.open, and leaves it open when autoClose is false', async () => {
    const { fs, disk } = await load()
    const fd = await new Promise<number>((resolve, reject) => { fs.open('r.txt', 'r+', (error, opened) => { if (error !== null) reject(error); else resolve(opened as number) }) })
    const read = fs.createReadStream(null, { fd, autoClose: false, encoding: 'utf8', start: 0, end: 4 })
    const text = await new Promise<string>((resolve, reject) => {
      let out = ''
      read.on('data', (chunk) => { out += chunk }).on('end', () => { resolve(out) }).on('error', reject)
    })
    expect(text).toBe('hello')
    const write = fs.createWriteStream(null, { fd, autoClose: false, start: 0 })
    await new Promise<void>((resolve) => { write.on('finish', () => { resolve() }); write.end('HELLO') })
    // The descriptor is still ours: a read through it works.
    const again = await new Promise<number>((resolve, reject) => { fs.read(fd, new Uint8Array(2), 0, 2, 0, (error, n) => { if (error !== null) reject(error); else resolve(n) }) })
    expect(again).toBe(2)
    await new Promise<void>((resolve, reject) => { fs.close(fd, (error) => { if (error !== null) reject(error); else resolve() }) })
    expect(await disk.readRealFile('r.txt')).toBe(`HELLO${CONTENT.slice(5)}`)
  })

  it('flushes before it closes when asked: flush: true finishes and the bytes are on disk', async () => {
    const { fs, disk } = await load()
    const write = fs.createWriteStream('flushed.txt', { flush: true })
    await new Promise<void>((resolve, reject) => { write.on('close', () => { resolve() }).on('error', reject); write.end('flushed') })
    expect(await disk.readRealFile('flushed.txt')).toBe('flushed')
  })

  it('close(callback) of a read stream calls back once the stream has closed, and of a write stream after it has finished', async () => {
    const { fs, disk } = await load()
    const read = fs.createReadStream('r.txt')
    await new Promise<void>((resolve) => { read.close(() => { resolve() }) })
    expect(read.destroyed).toBe(true)
    const write = fs.createWriteStream('c.txt')
    write.write('closed')
    await new Promise<void>((resolve) => { write.close(() => { resolve() }) })
    expect(await disk.readRealFile('c.txt')).toBe('closed')
  })
})

describe('as graceful-fs and fs-extra use them', () => {
  /** graceful-fs's patch of `fs.ReadStream`, as it writes it (polyfills/legacy-streams aside): a subclass with its own `open()`, started by `apply`. */
  function gracefulRead (fs: Fs): { new (path: string, options?: object): any, (path: string, options?: object): any, prototype: any } {
    const fs$ReadStream = fs.ReadStream as any
    function ReadStream$ (this: any, path: string, options?: object): any {
      if (this instanceof ReadStream$) {
        fs$ReadStream.apply(this, arguments)
        return this
      }
      return (ReadStream$ as any).apply(Object.create(ReadStream$.prototype), arguments)
    }
    ReadStream$.prototype = Object.create(fs$ReadStream.prototype)
    ReadStream$.prototype.open = function ReadStream$open (this: any): void {
      const that = this
      fs.open(that.path, that.flags, that.mode, function (error, fd) {
        if (error !== null) {
          if (that.autoClose) that.destroy()
          that.emit('error', error)
        } else {
          that.fd = fd
          that.emit('open', fd)
          that.read()
        }
      })
    }
    return ReadStream$ as never
  }

  function gracefulWrite (fs: Fs): { new (path: string, options?: object): any, (path: string, options?: object): any, prototype: any } {
    const fs$WriteStream = fs.WriteStream as any
    function WriteStream$ (this: any, path: string, options?: object): any {
      if (this instanceof WriteStream$) {
        fs$WriteStream.apply(this, arguments)
        return this
      }
      return (WriteStream$ as any).apply(Object.create(WriteStream$.prototype), arguments)
    }
    WriteStream$.prototype = Object.create(fs$WriteStream.prototype)
    WriteStream$.prototype.open = function WriteStream$open (this: any): void {
      const that = this
      fs.open(that.path, that.flags, that.mode, function (error, fd) {
        if (error !== null) {
          that.destroy()
          that.emit('error', error)
        } else {
          that.fd = fd
          that.emit('open', fd)
        }
      })
    }
    return WriteStream$ as never
  }

  it('a ReadStream subclassed by Object.create, with its own open and started with apply, reads the file and says open then close', async () => {
    const { fs } = await load()
    const Patched = gracefulRead(fs)
    const stream = new Patched('r.txt', { encoding: 'utf8' })
    expect(stream).toBeInstanceOf(fs.ReadStream)
    expect(stream.pending).toBe(true)
    const log = await eventsOf(stream, READ_EVENTS)
    expect(log).toEqual(['open:number', `data:${CONTENT}`, 'end', 'close'])
    expect(stream.bytesRead).toBe(CONTENT.length)
  })

  it('called without new it still answers a stream of the subclass, and createReadStream of graceful-fs\'s own is `new Patched`', async () => {
    const { fs } = await load()
    const Patched = gracefulRead(fs)
    const stream = Patched('r.txt', { start: 6, end: 10, encoding: 'utf8' })
    expect(stream).toBeInstanceOf(Patched)
    expect(await eventsOf(stream, READ_EVENTS)).toEqual(['open:number', 'data:world', 'end', 'close'])
  })

  it('a failed open of the subclass is one error, then close: the stream is not left half open', async () => {
    const { fs } = await load()
    const Patched = gracefulRead(fs)
    const stream = new Patched('missing.txt')
    const errors: string[] = []
    stream.on('error', (error: { code: string }) => { errors.push(error.code) })
    const log = await eventsOf(stream, ['open', 'data', 'end', 'close'])
    expect(errors).toEqual(['ENOENT'])
    expect(log).toEqual(['close'])
  })

  it('a WriteStream subclassed the same way writes the file and closes after it finishes', async () => {
    const { fs, disk } = await load()
    const Patched = gracefulWrite(fs)
    const stream = new Patched('written.txt')
    expect(stream).toBeInstanceOf(fs.WriteStream)
    stream.write('graceful ')
    stream.end('fs')
    expect(await eventsOf(stream, WRITE_EVENTS)).toEqual(['open:number', 'finish', 'close'])
    expect(stream.bytesWritten).toBe('graceful fs'.length)
    expect(await disk.readRealFile('written.txt')).toBe('graceful fs')
  })

  it('a WriteStream whose own open fails is one error, then close', async () => {
    const { fs } = await load()
    const Patched = gracefulWrite(fs)
    const stream = new Patched('no-such-folder/file.txt')
    stream.on('error', () => {})
    expect(await eventsOf(stream, ['finish', 'close'])).toEqual(['close'])
  })

  it('the same as Node\'s: a stream with an open of its own opened by a real ReadStream says what the shim says', async () => {
    const { fs, real } = await load()
    const run = async (Base: typeof nodeFs.ReadStream | Fs['ReadStream'], openWith: (path: string, flags: string, callback: (error: Error | null, fd: number) => void) => void, path: string): Promise<string[]> => {
      function Sub (this: any, p: string, options?: object): any {
        ;(Base as any).apply(this, arguments)
        return this
      }
      Sub.prototype = Object.create((Base as any).prototype)
      Sub.prototype.open = function (this: any): void {
        const that = this
        openWith(that.path, that.flags, (error, fd) => {
          if (error !== null) { that.destroy(); that.emit('error', error) } else { that.fd = fd; that.emit('open', fd); that.read() }
        })
      }
      return await eventsOf(new (Sub as any)(path, { encoding: 'utf8' }), READ_EVENTS)
    }
    const ours = await run(fs.ReadStream, (path, flags, callback) => { fs.open(path, flags, callback as never) }, 'r.txt')
    const theirs = await run(nodeFs.ReadStream, (path, flags, callback) => { nodeFs.open(path, flags, callback as never) }, real)
    expect(ours).toEqual(theirs)
  })

  it('an ES class extends them, with its own open as a method, and is read the same', async () => {
    const { fs } = await load()
    let opened = 0
    class Mine extends (fs.ReadStream as unknown as Subclassable) {
      open (): void {
        opened++
        fs.open(this.path, this.flags, this.mode, (error, fd) => {
          if (error !== null) { this.destroy(error); return }
          this.fd = fd
          this.emit('open', fd)
          this.read()
        })
      }
    }
    const stream = new Mine('r.txt', { encoding: 'utf8' })
    expect(stream).toBeInstanceOf(fs.ReadStream)
    expect(await eventsOf(stream, READ_EVENTS)).toEqual(['open:number', `data:${CONTENT}`, 'end', 'close'])
    expect(opened).toBe(1)

    class Quiet extends (fs.WriteStream as unknown as Subclassable) {}
    const quiet = new Quiet('quiet.txt')
    quiet.end('q')
    expect(await eventsOf(quiet, WRITE_EVENTS)).toEqual(['open:number', 'ready', 'finish', 'close'])
  })

  it('a subclass that replaced open before its own constructor finished has the base waiting for it', async () => {
    const { fs } = await load()
    const order: string[] = []
    class Late extends (fs.ReadStream as unknown as Subclassable) {
      late: string
      constructor (path: string) {
        super(path, { encoding: 'utf8' })
        order.push('constructor done')
        this.late = 'set'
      }

      open (): void {
        order.push(`open sees ${this.late}`)
        fs.open(this.path, this.flags, this.mode, (error, fd) => {
          if (error !== null) { this.destroy(error); return }
          this.fd = fd
          this.emit('open', fd)
          this.read()
        })
      }
    }
    const stream = new Late('r.txt')
    await eventsOf(stream, READ_EVENTS)
    expect(order).toEqual(['constructor done', 'open sees set'])
  })
})
