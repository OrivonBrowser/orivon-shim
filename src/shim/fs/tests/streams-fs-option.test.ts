// `fs.createReadStream` and `fs.createWriteStream` with the `fs` option and the `signal` option, each scenario run by Node's
// own `fs` over a real folder and by the shim over a real folder, and the two traces held equal: every call a stream makes of
// the `fs` it was given (its name, its arguments, the order), the events it emits, and the error a bad option throws. The
// descriptor numbers are the host's, so a descriptor is written `fd`; a path is written as the name the scenario gave it.

import { afterEach, describe, expect, it } from 'vitest'
import { onBothSides, sleep, type Side } from './support/both-sides.js'
import { unloadShim } from './support/shim-on-disk.js'

afterEach(async () => { await unloadShim() })

type Callback = (...args: unknown[]) => void
type Ops = Record<string, (...args: any[]) => unknown>
/** What a test reads of a stream: the members of the two classes and of the emitter. */
type AnyStream = Record<string, any> & {
  on: (name: string, listener: (...args: any[]) => void) => unknown
  once: (name: string, listener: (...args: any[]) => void) => unknown
  destroy: (error?: Error) => unknown
  write: (chunk: unknown) => boolean
  end: (chunk?: unknown) => unknown
}

const WORDS = 'hello world 0123456789'
const FILES = { 'a.txt': WORDS }

/** An argument as a trace shows it: a path as its name, a descriptor as `fd`, a buffer by its length. */
function shown (side: Side, value: unknown): string {
  if (typeof value === 'string') return value.replace(side.path('a.txt').slice(0, -'a.txt'.length), '')
  if (ArrayBuffer.isView(value)) return `Buffer(${(value as Uint8Array).length})`
  if (Array.isArray(value)) return `[${value.length} chunks]`
  return String(value)
}

/**
 * An `fs` for a stream: each member Node's own or the shim's, writing its call into `calls` first. The call's own path
 * and descriptor become names, so the two sides' traces are the same text.
 */
function spying (side: Side, calls: string[], names: readonly string[], replace: Ops = {}): Ops {
  const ops: Ops = {}
  for (const name of names) {
    const own = (side.fs as unknown as Ops)[name] as (...args: unknown[]) => unknown
    ops[name] = function (...args: unknown[]) {
      const shownArgs = args.slice(0, -1).map((value, index) => (index === 0 && name !== 'open' && typeof value === 'number') ? 'fd' : shown(side, value))
      calls.push(`${name}(${shownArgs.join(', ')})`)
      return own.call(side.fs, ...args)
    }
  }
  return { ...ops, ...replace }
}

/** What constructing a stream threw, as `code: message`, or `ok`. */
function constructing (make: () => AnyStream): string {
  try {
    const stream = make()
    stream.on('error', () => {})
    stream.destroy()
    return 'ok'
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    return `${code}: ${message}`
  }
}

/** Every event of `names` a stream emits, in order, until its 'close'; a chunk by its length, an error by its code. */
async function traceOf (stream: AnyStream, names: readonly string[] = ['open', 'ready', 'data', 'end', 'finish', 'error', 'close']): Promise<string[]> {
  const log: string[] = []
  for (const name of names) {
    stream.on(name, (value?: unknown) => {
      if (name === 'data') log.push(`data:${(value as Buffer).length}`)
      else if (name === 'error') log.push(`error:${(value as { code?: string }).code}:${(value as Error).message}`)
      else if (name === 'open') log.push(`open:${typeof value}`)
      else log.push(name)
    })
  }
  await new Promise<void>((resolve) => { stream.once('close', () => { resolve() }) })
  await sleep(5)
  return log
}

/**
 * `traceOf` for a stream ended before its open has answered: 'close' may then come before the open does, so the trace is
 * read once 'ready' came too, or after five seconds without it, for the comparison to say what is missing.
 */
async function traceOfEnded (stream: AnyStream): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const ready = new Promise<void>((resolve) => { stream.once('ready', () => { resolve() }) })
  const log = await traceOf(stream)
  await Promise.race([ready, new Promise<void>((resolve) => { timer = setTimeout(resolve, 5000) })])
  clearTimeout(timer)
  return [...log]
}

/** The scenarios, each of a side. The key is the name the test is run under. */
const SCENARIOS: Record<string, (side: Side) => Promise<string[]>> = {
  'a read stream calls open, read and close of the fs it is given': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createReadStream(side.path('a.txt'), { fs: spying(side, calls, ['open', 'read', 'close']), highWaterMark: 8 } as never) as unknown as AnyStream
    return [...await traceOf(stream), ...calls]
  },
  'a read stream passes start as the position of every read, and stops at end': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createReadStream(side.path('a.txt'), { fs: spying(side, calls, ['open', 'read', 'close']), start: 3, end: 9, highWaterMark: 4 } as never) as unknown as AnyStream
    return [...await traceOf(stream), ...calls]
  },
  'a read stream over a descriptor uses the fs it is given and opens nothing': async (side) => {
    const calls: string[] = []
    const fd = await new Promise<number>((resolve, reject) => { side.fs.open(side.path('a.txt'), 'r', (error, descriptor) => { error === null ? resolve(descriptor) : reject(error) }) })
    const stream = side.fs.createReadStream(null as never, { fd, fs: spying(side, calls, ['read', 'close']) } as never) as unknown as AnyStream
    return [...await traceOf(stream), ...calls]
  },
  'a read stream whose fs fails to open ends with that error and closes nothing': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createReadStream(side.path('a.txt'), {
      fs: {
        open (_path: string, _flags: string, _mode: number, callback: Callback) { calls.push('open'); callback(Object.assign(new Error('open failed'), { code: 'EOPEN' })) },
        read: side.fs.read,
        close () { calls.push('close') }
      }
    } as never) as unknown as AnyStream
    return [...await traceOf(stream), ...calls]
  },
  'a read stream whose fs fails to read ends with that error and closes the descriptor': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createReadStream(side.path('a.txt'), {
      fs: {
        open: spying(side, calls, ['open']).open,
        read (_fd: number, _buffer: Buffer, _offset: number, _length: number, _position: unknown, callback: Callback) { calls.push('read'); callback(Object.assign(new Error('read failed'), { code: 'EREAD' }), 0, _buffer) },
        close (fd: number, callback: Callback) { calls.push('close'); side.fs.close(fd, callback as never) }
      }
    } as never) as unknown as AnyStream
    return [...await traceOf(stream), ...calls]
  },
  'a read stream whose fs fails to close ends with that error': async (side) => {
    const stream = side.fs.createReadStream(side.path('a.txt'), {
      fs: {
        open: side.fs.open,
        read: side.fs.read,
        close (fd: number, callback: Callback) { side.fs.close(fd, () => { callback(Object.assign(new Error('close failed'), { code: 'ECLOSE' })) }) }
      }
    } as never) as unknown as AnyStream
    return await traceOf(stream)
  },
  'a read stream with autoClose false never calls close': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createReadStream(side.path('a.txt'), { fs: { open: spying(side, calls, ['open']).open, read: spying(side, calls, ['read']).read }, autoClose: false } as never) as unknown as AnyStream
    const trace: string[] = []
    await new Promise<void>((resolve) => { stream.on('end', () => { trace.push('end'); resolve() }); stream.resume() })
    await sleep(10)
    const fd = stream.fd as number
    trace.push(`fd kept: ${typeof fd}`)
    await new Promise<void>((resolve) => { side.fs.close(fd, () => { resolve() }) })
    return [...trace, ...calls]
  },
  'a read stream refuses an fs that lacks a function it needs': async (side) => {
    const { open, read, close } = side.fs
    return [
      `empty: ${constructing(() => side.fs.createReadStream(side.path('a.txt'), { fs: {} } as never) as never)}`,
      `open only: ${constructing(() => side.fs.createReadStream(side.path('a.txt'), { fs: { open } } as never) as never)}`,
      `open and read: ${constructing(() => side.fs.createReadStream(side.path('a.txt'), { fs: { open, read } } as never) as never)}`,
      `open and read, autoClose false: ${constructing(() => side.fs.createReadStream(side.path('a.txt'), { fs: { open, read }, autoClose: false } as never) as never)}`,
      `read and close over a descriptor: ${constructing(() => side.fs.createReadStream(null as never, { fd: 1000000, fs: { read, close } } as never) as never)}`,
      `open not a function: ${constructing(() => side.fs.createReadStream(side.path('a.txt'), { fs: { open: 1, read, close } } as never) as never)}`,
      `a number: ${constructing(() => side.fs.createReadStream(side.path('a.txt'), { fs: 5 } as never) as never)}`,
      `null is no fs: ${constructing(() => side.fs.createReadStream(side.path('a.txt'), { fs: null } as never) as never)}`
    ]
  },
  'a write stream calls open, writev and close, one writev for the chunks it holds': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createWriteStream(side.path('w.txt'), { fs: spying(side, calls, ['open', 'write', 'writev', 'close']) } as never) as unknown as AnyStream
    stream.cork()
    stream.write('aa')
    stream.write('bbb')
    stream.write('c')
    stream.uncork()
    stream.end('dd')
    return [...await traceOf(stream), ...calls, `file: ${await side.read('w.txt')}`]
  },
  'a write stream with start and flush passes the position and syncs before it closes': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createWriteStream(side.path('w.txt'), { fs: spying(side, calls, ['open', 'write', 'writev', 'close', 'fsync']), start: 2, flush: true } as never) as unknown as AnyStream
    stream.write('xx')
    stream.end('yy')
    return [...await traceOf(stream), ...calls]
  },
  'a write stream whose fs has only writev writes with it': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createWriteStream(side.path('w.txt'), {
      fs: {
        open: side.fs.open,
        close: side.fs.close,
        writev (fd: number, chunks: Buffer[], position: unknown, callback: Callback) { calls.push(`writev(${chunks.length} chunks, ${String(position)})`); side.fs.writev(fd, chunks, position as number, callback as never) }
      }
    } as never) as unknown as AnyStream
    stream.write('1')
    stream.write('2')
    stream.end('3')
    return [...await traceOf(stream), ...calls, `file: ${await side.read('w.txt')}`]
  },
  'a write stream whose fs has only write writes each chunk with it': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createWriteStream(side.path('w.txt'), {
      fs: {
        open: side.fs.open,
        close: side.fs.close,
        write (fd: number, data: Buffer, offset: number, length: number, position: unknown, callback: Callback) { calls.push(`write(${data.length}, ${offset}, ${length}, ${String(position)})`); side.fs.write(fd, data, offset, length, position as number, callback as never) }
      }
    } as never) as unknown as AnyStream
    stream.write('1')
    stream.write('22')
    stream.end('333')
    return [...await traceOf(stream), ...calls, `file: ${await side.read('w.txt')}`]
  },
  'a write stream whose fs fails to write ends with that error and closes the descriptor': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createWriteStream(side.path('w.txt'), {
      fs: {
        open: side.fs.open,
        write (_fd: number, data: Buffer, _offset: number, _length: number, _position: unknown, callback: Callback) { calls.push('write'); callback(Object.assign(new Error('write failed'), { code: 'EWRITE' }), 0, data) },
        close (fd: number, callback: Callback) { calls.push('close'); side.fs.close(fd, callback as never) }
      }
    } as never) as unknown as AnyStream
    stream.write('abc')
    return [...await traceOf(stream), ...calls]
  },
  'a write stream retries a write of no bytes, six times, then fails': async (side) => {
    const calls: string[] = []
    const stream = side.fs.createWriteStream(side.path('w.txt'), {
      fs: {
        open: side.fs.open,
        write (_fd: number, data: Buffer, _offset: number, _length: number, _position: unknown, callback: Callback) { calls.push('write'); callback(null, 0, data) },
        close: side.fs.close
      }
    } as never) as unknown as AnyStream
    stream.write('abc')
    return [...await traceOf(stream), ...calls]
  },
  'a write stream treats EAGAIN as a write of no bytes': async (side) => {
    const calls: string[] = []
    let refused = 2
    const stream = side.fs.createWriteStream(side.path('w.txt'), {
      fs: {
        open: side.fs.open,
        write (fd: number, data: Buffer, offset: number, length: number, position: unknown, callback: Callback) {
          calls.push('write')
          if (refused-- > 0) { callback(Object.assign(new Error('again'), { code: 'EAGAIN' }), 0, data); return }
          side.fs.write(fd, data, offset, length, position as number, callback as never)
        },
        close: side.fs.close
      }
    } as never) as unknown as AnyStream
    stream.end('abc')
    return [...await traceOf(stream), ...calls, `file: ${await side.read('w.txt')}`]
  },
  'a write stream refuses an fs that lacks a function it needs': async (side) => {
    const { open, write, writev, close, fsync } = side.fs
    const make = (options: object): string => constructing(() => side.fs.createWriteStream(side.path('w.txt'), options as never) as never)
    return [
      `empty: ${make({ fs: {} })}`,
      `open only: ${make({ fs: { open } })}`,
      `open and write, no close: ${make({ fs: { open, write } })}`,
      `open, writev and close: ${make({ fs: { open, writev, close } })}`,
      `flush with no fsync: ${make({ fs: { open, write, close }, flush: true })}`,
      `flush with fsync: ${make({ fs: { open, write, close, fsync }, flush: true })}`,
      `flush not a boolean: ${make({ flush: 1 })}`
    ]
  },
  'a stream over a FileHandle refuses an fs, as Node does': async (side) => {
    const handle = await side.promises.open(side.path('a.txt'))
    const fs = { open: side.fs.open, read: side.fs.read, close: side.fs.close }
    const trace = [
      `fd option: ${constructing(() => side.fs.createReadStream(null as never, { fd: handle, fs } as never) as never)}`,
      `createReadStream: ${constructing(() => handle.createReadStream({ fs }))}`,
      `createWriteStream: ${constructing(() => handle.createWriteStream({ fs }))}`
    ]
    await handle.close()
    return trace
  },
  'a signal aborted while the stream reads destroys it with an AbortError, then closes': async (side) => {
    const controller = new AbortController()
    const stream = side.fs.createReadStream(side.path('a.txt'), { signal: controller.signal, highWaterMark: 4 } as never) as unknown as AnyStream
    stream.on('data', () => { if (!controller.signal.aborted) controller.abort() })
    const trace = await traceOf(stream)
    return [...trace, `destroyed: ${String(stream.destroyed)}`, `fd: ${typeof stream.fd}`]
  },
  'a signal already aborted destroys the stream before it reads': async (side) => {
    const controller = new AbortController()
    controller.abort()
    const stream = side.fs.createReadStream(side.path('a.txt'), { signal: controller.signal } as never) as unknown as AnyStream
    const trace = await traceOfEnded(stream)
    return [...trace, `fd: ${typeof stream.fd}`]
  },
  'a signal aborted while a write stream writes destroys it with an AbortError': async (side) => {
    const controller = new AbortController()
    const stream = side.fs.createWriteStream(side.path('w.txt'), { signal: controller.signal } as never) as unknown as AnyStream
    stream.write('abc')
    controller.abort()
    return await traceOfEnded(stream)
  },
  'a signal that is not an AbortSignal is refused': async (side) => [
    `read: ${constructing(() => side.fs.createReadStream(side.path('a.txt'), { signal: 5 } as never) as never)}`,
    `write: ${constructing(() => side.fs.createWriteStream(side.path('w.txt'), { signal: 5 } as never) as never)}`
  ]
}

/** Scenarios whose trace differs from Node's, keyed as the scenario, with the lines that differ. */
const DIFFERENT: Record<string, { node: string[], shim: string[] }> = {}

describe('fs.createReadStream and fs.createWriteStream with the fs and signal options answer as Node does', () => {
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    it(name, async () => {
      const { node, shim } = await onBothSides(FILES, scenario)
      const expected = DIFFERENT[name]
      if (expected === undefined) {
        expect(shim).toEqual(node)
      } else {
        expect(node.filter((line) => !shim.includes(line))).toEqual(expected.node)
        expect(shim.filter((line) => !node.includes(line))).toEqual(expected.shim)
      }
    })
  }
})
