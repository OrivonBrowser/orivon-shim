// `fs.Utf8Stream` over a real directory (tests/support/real-disk-fs.ts), each scenario run beside Node's own class from
// `node:fs` on a folder of its own (Node 24.11.1), so what the events, the file and the errors say is what Node says. A
// synchronous stream needs the Worker's synchronous twin, which a test adds (`withTwin`) and a page does not have.

import { once } from 'node:events'
import nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { Buffer as ShimBuffer } from '../../polyfills/buffer.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { captureUncaught } from '../../tests/support/uncaught-capture.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

interface Stream {
  [key: string]: any
  [Symbol.dispose]: () => void
  on: (event: string, listener: (...args: any[]) => void) => unknown
  once: (event: string, listener: (...args: any[]) => void) => unknown
}

interface Side {
  readonly name: 'node' | 'shim'
  readonly Utf8Stream: new (options?: unknown) => Stream
  readonly folder: string
  readonly at: (path: string) => string
  /** A descriptor of a file opened for appending, the way this side opens one. */
  readonly Buffer: typeof Buffer
  readonly open: (path: string) => Promise<number>
  /** The code of the error `fstat` raises for `fd`, or `none`. */
  readonly fstatCode: (fd: number) => Promise<string>
  /** Watches this side's own `fsyncSync` (it still runs): the returned function lists the types of the descriptors it was called with. */
  readonly watchFsyncSync: () => () => string[]
}

let disk: RealDiskFs | undefined
const nodeFolders: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  for (const folder of nodeFolders.splice(0)) nodeFs.rmSync(folder, { recursive: true, force: true })
})

function nodeSide (): Side {
  const folder = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-utf8-'))
  nodeFolders.push(folder)
  return {
    name: 'node',
    Utf8Stream: (nodeFs as unknown as { Utf8Stream: Side['Utf8Stream'] }).Utf8Stream,
    Buffer,
    folder,
    at: (path) => join(folder, path),
    open: async (path) => await new Promise((resolve, reject) => { nodeFs.open(path, 'a', (error, fd) => { if (error !== null) reject(error); else resolve(fd) }) }),
    fstatCode: async (fd) => await new Promise((resolve) => { nodeFs.fstat(fd, (error) => { resolve((error as { code?: string } | null)?.code ?? 'none') }) }),
    watchFsyncSync: () => {
      const spy = vi.spyOn(nodeFs, 'fsyncSync')
      return () => spy.mock.calls.map(([fd]) => typeof fd)
    }
  }
}

async function shimSide (withTwin = false): Promise<Side & { readonly fs: Fs, readonly disk: RealDiskFs }> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = (withTwin ? { ...made.orivon, [SYNCHRONOUS]: { fs: made.syncFs } } : made.orivon) as Orivon
  const fs = await import('../fs.js')
  return {
    name: 'shim',
    fs,
    disk: made,
    Utf8Stream: fs.Utf8Stream as unknown as Side['Utf8Stream'],
    Buffer: ShimBuffer as unknown as typeof Buffer,
    folder: made.root,
    at: (path) => path,
    open: async (path) => await new Promise((resolve, reject) => { fs.open(path, 'a', (error, fd) => { if (error !== null) reject(error); else resolve(fd as number) }) }),
    fstatCode: async (fd) => await new Promise((resolve) => { fs.fstat(fd, (error) => { resolve((error as { code?: string } | null)?.code ?? 'none') }) }),
    watchFsyncSync: () => {
      const spy = vi.spyOn(fs.default as unknown as { fsyncSync: (fd: number) => void }, 'fsyncSync')
      return () => spy.mock.calls.map(([fd]) => typeof fd)
    }
  }
}

/** Both sides, and what `run` answers for each; `withTwin` gives the shim the synchronous channel of a Worker. */
async function both<T> (run: (side: Side) => Promise<T>, withTwin = false): Promise<{ node: T, shim: T }> {
  const node = await run(nodeSide())
  const shim = await run(await shimSide(withTwin))
  return { node, shim }
}

async function untilEvent (stream: Stream, event: string): Promise<unknown[]> {
  return await Promise.race([
    once(stream as never, event),
    new Promise<never>((_resolve, reject) => setTimeout(() => { reject(new Error(`no '${event}' event`)) }, 4000))
  ])
}

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** The events `stream` emits, in order, by name (a `write` with the byte count it reports). */
function events (stream: Stream, names = ['ready', 'write', 'drain', 'finish', 'close', 'error', 'drop']): string[] {
  const seen: string[] = []
  for (const name of names) {
    stream.on(name, (arg?: unknown) => { seen.push(name === 'write' ? `write:${String(arg)}` : name === 'error' ? `error:${(arg as Error).message}` : name) })
  }
  return seen
}

const read = (side: Side, path: string): string => nodeFs.readFileSync(join(side.folder, path), 'utf8')

describe('an asynchronous stream over a path', () => {
  it('opens, writes what it is given in order, drains, and finishes and closes on end', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ dest: side.at('log.txt') })
      const seen = events(stream)
      expect(stream.write('héllo ')).toBe(true)
      stream.write('wörld €\n')
      await untilEvent(stream, 'drain')
      stream.end()
      await untilEvent(stream, 'close')
      return { seen, file: read(side, 'log.txt') }
    })
    expect(answers.node).toEqual({ seen: ['ready', 'write:18', 'drain', 'finish', 'close'], file: 'héllo wörld €\n' })
    expect(answers.shim).toEqual(answers.node)
  })

  it('appends to what the file holds, unless `append` is false', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 'a.txt'), 'old\n')
      const keep = new side.Utf8Stream({ dest: side.at('a.txt') })
      keep.write('one\n')
      keep.end()
      await untilEvent(keep, 'close')
      const first = read(side, 'a.txt')
      const replace = new side.Utf8Stream({ dest: side.at('a.txt'), append: false })
      replace.write('two\n')
      replace.end()
      await untilEvent(replace, 'close')
      return [first, read(side, 'a.txt'), keep.append, replace.append]
    })
    expect(answers.node).toEqual(['old\none\n', 'two\n', true, false])
    expect(answers.shim).toEqual(answers.node)
  })

  it('makes the folder of its file when `mkdir` is true, and fails to open without it', async () => {
    const answers = await both(async (side) => {
      const made = new side.Utf8Stream({ dest: side.at('deep/er/log.txt'), mkdir: true })
      made.write('x')
      made.end()
      await untilEvent(made, 'close')
      const bare = new side.Utf8Stream({ dest: side.at('absent/log.txt') })
      const [failure] = await untilEvent(bare, 'error') as [Error & { code?: string }]
      return [read(side, 'deep/er/log.txt'), failure.code, made.mkdir, bare.mkdir]
    })
    expect(answers.node).toEqual(['x', 'ENOENT', true, false])
    expect(answers.shim).toEqual(answers.node)
  })

  it('holds what is under `minLength` until it is flushed, and drops what passes `maxLength`', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ dest: side.at('buf.txt'), minLength: 8, maxLength: 20 })
      const seen = events(stream)
      await untilEvent(stream, 'ready')
      stream.write('abc')
      const held = read(side, 'buf.txt')
      stream.write('0123456789abcdefghij')
      await new Promise<void>((resolve) => { stream.flush((error?: Error | null) => { seen.push(`flushed:${error === undefined || error === null ? 'ok' : error.message}`); resolve() }) })
      stream.end()
      await untilEvent(stream, 'close')
      return { held, seen, file: read(side, 'buf.txt') }
    })
    expect(answers.node.held).toBe('')
    expect(answers.node.seen).toEqual(['ready', 'drop', 'write:3', 'drain', 'flushed:ok', 'finish', 'close'])
    expect(answers.shim).toEqual(answers.node)
  })

  it('writes to a descriptor it is given, and closes it at the end', async () => {
    const answers = await both(async (side) => {
      const fd = await side.open(side.at('fd.txt'))
      const stream = new side.Utf8Stream({ fd })
      const seen = events(stream)
      stream.write('by descriptor')
      await untilEvent(stream, 'drain')
      stream.end()
      await untilEvent(stream, 'close')
      return { seen, file: read(side, 'fd.txt'), after: await side.fstatCode(fd), file_: stream.file }
    })
    expect(answers.node).toEqual({ seen: ['ready', 'write:13', 'drain', 'finish', 'close'], file: 'by descriptor', after: 'EBADF', file_: null })
    expect(answers.shim).toEqual(answers.node)
  })

  it('reopens its file, so a log that was moved is written again at its path', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ dest: side.at('r.log') })
      await untilEvent(stream, 'ready')
      stream.write('first\n')
      await untilEvent(stream, 'drain')
      nodeFs.renameSync(join(side.folder, 'r.log'), join(side.folder, 'r.old'))
      stream.reopen()
      await untilEvent(stream, 'drain')
      stream.write('second\n')
      await untilEvent(stream, 'drain')
      stream.end()
      await untilEvent(stream, 'close')
      return [read(side, 'r.old'), read(side, 'r.log')]
    })
    expect(answers.node).toEqual(['first\n', 'second\n'])
    expect(answers.shim).toEqual(answers.node)
  })

  it('answers the properties it was made with', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ dest: side.at('p.txt'), minLength: 4, maxLength: 99, periodicFlush: 0, fsync: false, mode: 0o640 })
      await untilEvent(stream, 'ready')
      const seen = [stream.file, stream.mode, stream.minLength, stream.maxLength, stream.writing, stream.sync, stream.fsync, stream.append, stream.periodicFlush, stream.contentMode, stream.mkdir, stream.fd >= 0]
      stream.destroy()
      await untilEvent(stream, 'close')
      return seen
    })
    expect(answers.node.slice(1)).toEqual([0o640, 4, 99, false, false, false, true, 0, 'utf8', false, true])
    expect(String(answers.node[0]).endsWith('p.txt')).toBe(true)
    expect(answers.shim.slice(1)).toEqual(answers.node.slice(1))
    expect(answers.shim[0]).toBe('p.txt')
  })

  it('is destroyed by Symbol.dispose', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ dest: side.at('d.txt') })
      const seen = events(stream)
      await untilEvent(stream, 'ready')
      stream[Symbol.dispose]()
      await untilEvent(stream, 'close')
      return seen
    })
    expect(answers.node).toEqual(['ready', 'close'])
    expect(answers.shim).toEqual(answers.node)
  })
})

describe('retrying a busy descriptor', () => {
  it('writes again after 100 ms when the write fails EAGAIN and `retryEAGAIN` agrees, handing it the lengths', async () => {
    const answers = await both(async (side) => {
      const calls: string[] = []
      let failed = false
      const stream = new side.Utf8Stream({
        fd: 99,
        retryEAGAIN: (error: Error & { code: string }, writing: number, remaining: number) => { calls.push(`retry:${error.code}:${writing}:${remaining}`); return true },
        fs: {
          write: (fd: number, data: string, encoding: string, callback: (error: Error | null, written?: number) => void) => {
            calls.push(`write:${fd}:${data}:${encoding}`)
            if (!failed) { failed = true; callback(Object.assign(new Error('busy'), { code: 'EAGAIN' })); return }
            callback(null, Buffer.byteLength(data))
          },
          fsync: (_fd: number, callback: () => void) => { callback() },
          close: (_fd: number, callback: () => void) => { callback() }
        }
      })
      const seen = events(stream)
      stream.write('abc')
      await untilEvent(stream, 'drain')
      const closed = untilEvent(stream, 'close')
      stream.end()
      await closed
      return { calls, seen }
    })
    expect(answers.node.calls).toEqual(['write:99:abc:utf8', 'retry:EAGAIN:3:0', 'write:99:abc:utf8'])
    expect(answers.shim).toEqual(answers.node)
  })
})

describe('a synchronous stream', () => {
  it('opens and writes with the synchronous calls, and flushSync puts the bytes in the file', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ dest: side.at('s.txt'), sync: true, minLength: 16 })
      const seen = events(stream)
      stream.write('small')
      const held = read(side, 's.txt')
      stream.flushSync()
      const flushed = read(side, 's.txt')
      stream.write('0123456789abcdef')
      const written = read(side, 's.txt')
      stream.end()
      await untilEvent(stream, 'close')
      return { held, flushed, written, seen, sync: stream.sync }
    }, true)
    expect(answers.node.held).toBe('')
    expect(answers.node.flushed).toBe('small')
    expect(answers.shim).toEqual(answers.node)
  })

  it('makes the folder with `mkdir`, and calls the `fsyncSync` of `fs` after every write with `fsync`', async () => {
    const answers = await both(async (side) => {
      const synced = side.watchFsyncSync()
      const stream = new side.Utf8Stream({ dest: side.at('made/s.txt'), sync: true, mkdir: true, fsync: true })
      const seen = events(stream)
      stream.write('x')
      const text = read(side, 'made/s.txt')
      stream.end()
      await untilEvent(stream, 'close')
      return [text, stream.fsync, synced(), seen.filter((name) => name.startsWith('error'))]
    }, true)
    expect(answers.node).toEqual(['x', true, ['number'], []])
    expect(answers.shim).toEqual(answers.node)
  })

  it('cannot open a path on the page, where no synchronous twin exists', async () => {
    const side = await shimSide()
    expect(() => new side.Utf8Stream({ dest: 'page.txt', sync: true })).toThrow(/synchronous|worker/i)
    try { new side.Utf8Stream({ dest: 'page.txt', sync: true }) } catch (error) { expect((error as { code?: string }).code).toBe('ERR_ORIVON_FS_SYNC_UNSUPPORTED') }
  })

  it('writes to a descriptor fs.open gave, as Node does', async () => {
    const { node, shim } = await both(async (side) => {
      const fd = await side.open(side.at('mixed.txt'))
      const stream = new side.Utf8Stream({ fd, sync: true })
      const closed = untilEvent(stream, 'close')
      stream.write('x')
      stream.end()
      await closed
      return side.name === 'node' ? nodeFs.readFileSync(side.at('mixed.txt'), 'utf8') : String((side as Side & { fs: Fs }).fs.readFileSync(side.at('mixed.txt'), 'utf8'))
    }, true)
    expect(shim).toBe(node)
    expect(shim).toBe('x')
  })
})

describe('descriptors 1 and 2', () => {
  it('write to process.stdout and process.stderr, and end without closing them', async () => {
    const side = await shimSide()
    for (const [fd, name] of [[1, 'stdout'], [2, 'stderr']] as const) {
      const written: string[] = []
      const spy = vi.spyOn(process[name], 'write').mockImplementation((chunk: unknown) => { written.push(String(chunk)); return true })
      const stream = new side.Utf8Stream({ fd })
      await untilEvent(stream, 'ready')
      const closed = untilEvent(stream, 'close')
      stream.write('to the console')
      stream.end()
      await closed
      spy.mockRestore()
      expect(written).toEqual(['to the console'])
      expect(await side.fstatCode(fd)).toBe('none')
    }
  })
})

describe('the options and the calls', () => {
  /** The error a call raises as `name code message`, or `none`; a stream it made is destroyed. */
  function errorOf (run: () => { destroy?: () => void } | unknown): string {
    try {
      const made = run() as { destroy?: () => void } | undefined
      made?.destroy?.()
      return 'none'
    } catch (error) {
      const failure = error as Error & { code?: string }
      return `${failure.constructor.name} ${failure.code ?? ''} ${failure.message}`
    }
  }

  const options: Array<[string, (side: Side) => unknown]> = [
    ['no options', () => undefined],
    ['a number for options', () => 5],
    ['null options', () => null],
    ['a boolean for the descriptor', () => ({ fd: true })],
    ['a number for options.fs', (side) => ({ fd: 1, fs: 5, dest: side.at('x') })],
    ['a number for options.fs.write', () => ({ fd: 1, fs: { write: 5 } })],
    ['a negative minLength', () => ({ fd: 1, minLength: -1 })],
    ['a minLength that is a string', () => ({ fd: 1, minLength: 'a' })],
    ['a minLength past maxWrite', () => ({ fd: 1, minLength: 20000 })],
    ['a minLength equal to maxWrite', () => ({ fd: 1, maxWrite: 5, minLength: 5 })],
    ['a sync that is a string', () => ({ fd: 1, sync: 'yes' })],
    ['an unknown contentMode', () => ({ fd: 1, contentMode: 'x' })],
    ['a retryEAGAIN that is a number', () => ({ fd: 1, retryEAGAIN: 5 })],
    ['an append that is a number', () => ({ fd: 1, append: 5 })],
    ['a mkdir that is a string', () => ({ fd: 1, mkdir: 'x' })],
    ['a periodicFlush that is a string', () => ({ fd: 1, periodicFlush: 'x' })]
  ]

  it.each(options)('raises what Node raises for %s', async (_name, make) => {
    const answers = await both(async (side) => errorOf(() => new side.Utf8Stream(make(side))))
    expect(answers.shim).toBe(answers.node)
    expect(answers.node).not.toBe('none')
  })

  it('raises what Node raises for a write of the wrong kind, and for a call after destroy', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ dest: side.at('w.txt') })
      await untilEvent(stream, 'ready')
      const buffer = new side.Utf8Stream({ dest: side.at('w2.txt'), contentMode: 'buffer' })
      await untilEvent(buffer, 'ready')
      const seen = [
        errorOf(() => stream.write(5)), errorOf(() => stream.write(side.Buffer.from('a'))), errorOf(() => buffer.write('a')),
        errorOf(() => buffer.write(new Uint8Array([97]))), buffer.contentMode, stream.contentMode
      ]
      stream.destroy()
      buffer.destroy()
      await untilEvent(stream, 'close')
      let flushed = 'not called'
      stream.flush((error?: Error) => { flushed = error?.message ?? 'no error' })
      seen.push(errorOf(() => stream.write('x')), errorOf(() => stream.end()), errorOf(() => stream.flushSync()), errorOf(() => stream.reopen()), flushed)
      return seen
    })
    expect(answers.shim).toEqual(answers.node)
    expect(answers.node[4]).toBe('buffer')
  })

  it('cannot reopen a stream made over a descriptor', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ fd: 1 })
      const seen = errorOf(() => { stream.reopen() })
      stream.destroy()
      return seen
    })
    expect(answers.node).toBe('Error ERR_OPERATION_FAILED Operation failed: Unable to reopen a file descriptor, you must pass a file to SonicBoom')
    expect(answers.shim).toBe(answers.node)
  })

  it('stops with the same error as Node in contentMode "buffer", where Node 24.11.1 loses the first chunk', async () => {
    const answers = await both(async (side) => {
      const stream = new side.Utf8Stream({ dest: side.at('buf.bin'), sync: true, contentMode: 'buffer' })
      const failed = untilEvent(stream, 'error')
      stream.write(side.Buffer.from('abc'))
      const [error] = await failed as [Error]
      return [error.message, read(side, 'buf.bin')]
    }, true)
    expect(answers.node).toEqual(["Cannot read properties of undefined (reading 'length')", ''])
    expect(answers.shim).toEqual(answers.node)
  })

  it('makes `periodicFlush` throw the TypeError Node 24.11.1 throws on every beat, since it flushes with a null callback', async () => {
    const answers: Record<string, string[]> = {}
    for (const side of [nodeSide(), await shimSide()]) {
      const capture = captureUncaught()
      try {
        const stream = new side.Utf8Stream({ dest: side.at('pf.txt'), periodicFlush: 10 })
        await untilEvent(stream, 'ready')
        await sleep(60)
        stream.destroy()
        await capture.settle()
        answers[side.name] = capture.uncaught.map((error) => (error as Error).message)
      } finally {
        capture.dispose()
      }
    }
    expect(answers.node?.[0]).toBe('The "cb" argument must be of type function. Received null')
    expect(answers.shim?.[0]).toBe(answers.node?.[0])
  })
})
