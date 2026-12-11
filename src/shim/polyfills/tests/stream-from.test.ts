// `Readable.from` of the page's `stream`, held to what Node 24.11 does (each expectation below was measured on
// `node:stream` first). Run twice: on the module a page bundle gets, built by the shim's own esbuild plugin for the
// browser (where readable-stream's `browser` field puts in a `from` that only throws), and on the module the other
// shim tests import. Also: `require('stream')` is one object for every caller, and `from` is reachable from every
// way an app names the module.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const RESULT = '__orivonStreamFromUnderTest'

interface ReadableLike {
  on: (event: string, listener: (...args: unknown[]) => void) => ReadableLike
  once: (event: string, listener: (...args: unknown[]) => void) => ReadableLike
  pause: () => void
  destroy: (error?: Error) => void
  readonly destroyed: boolean
  readonly _readableState: { objectMode: boolean, highWaterMark: number }
  [Symbol.asyncIterator]: () => AsyncIterator<unknown>
}
interface ReadableClass {
  new (options?: object): ReadableLike
  from: (iterable: unknown, options?: object) => ReadableLike
}
interface StreamModule { Readable: ReadableClass }
interface BufferClass { from: (text: string) => Uint8Array, isBuffer: (value: unknown) => boolean }

// A chunk in bytes is checked with ArrayBuffer.isView: under the test runner readable-stream makes Node's own Buffer.

/** Every way an app reaches the module, and the page's Buffer. */
interface Reached {
  readonly namespace: StreamModule & { default?: unknown }
  readonly byDefault: StreamModule
  readonly prefixed: StreamModule
  readonly required: StreamModule
  readonly requiredPrefixed: StreamModule
  readonly Buffer: BufferClass
}

/** The module as a page bundle has it: the shim's plugin, the browser platform, every import and require form. */
async function pageBundle (): Promise<Reached> {
  const entry = [
    "import * as namespace from 'stream'",
    "import byDefault from 'stream'",
    "import * as prefixed from 'node:stream'",
    "import { Buffer } from 'buffer'",
    `globalThis.${RESULT} = { namespace, byDefault, prefixed, required: require('stream'), requiredPrefixed: require('node:stream'), Buffer }`
  ].join('\n')
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO_ROOT, sourcefile: 'stream-from-entry.js', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  const text = built.outputFiles[0]?.text
  if (text === undefined) throw new Error('esbuild wrote nothing for the stream entry')
  // eslint-disable-next-line no-new-func -- runs the bundle the way a <script> tag would.
  new Function(text)()
  const reached = (globalThis as unknown as Record<string, Reached | undefined>)[RESULT]
  if (reached === undefined) throw new Error('the bundle did not run to its end')
  return reached
}

/** The module the other shim tests import. */
async function shimModule (): Promise<Reached> {
  const namespace = await import('../stream.js') as unknown as StreamModule & { default: StreamModule }
  const { Buffer } = await import('../buffer.js')
  return { namespace, byDefault: namespace.default, prefixed: namespace, required: namespace.default, requiredPrefixed: namespace.default, Buffer: Buffer as unknown as BufferClass }
}

const tick = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 10)) }

async function collect (readable: ReadableLike): Promise<unknown[]> {
  const chunks: unknown[] = []
  for await (const chunk of readable as unknown as AsyncIterable<unknown>) chunks.push(chunk)
  return chunks
}

/** What a stream emits until it settles: `data:<chunk>`, `end`, `error:<message>` and `close`, in order. */
async function events (readable: ReadableLike): Promise<string[]> {
  const seen: string[] = []
  readable.on('data', (chunk) => seen.push(`data:${String(chunk)}`))
  readable.on('end', () => seen.push('end'))
  readable.on('error', (error) => seen.push(`error:${(error as Error).message}`))
  readable.on('close', () => seen.push('close'))
  await tick()
  return seen
}

function thrown (run: () => unknown): unknown {
  try { run() } catch (error) { return error }
  return undefined
}

/** An iterator of 1000 numbers that counts the calls of its `return`. */
function counted (kind: 'sync' | 'async'): { iterable: object, returned: () => number } {
  let returned = 0
  let at = 0
  const step = (): IteratorResult<number> => (at < 1000 ? { value: at++, done: false } : { value: undefined, done: true })
  const end = (): IteratorResult<number> => { returned++; return { value: undefined, done: true } }
  const iterator = kind === 'sync'
    ? { next: step, return: end }
    : { next: async () => step(), return: async () => end() }
  const iterable = kind === 'sync' ? { [Symbol.iterator]: () => iterator } : { [Symbol.asyncIterator]: () => iterator }
  return { iterable, returned: () => returned }
}

describe.each([
  ['a page bundle', pageBundle],
  ['the shim module', shimModule]
])('Readable.from in %s', (_where, load) => {
  let reached: Reached
  let Readable: ReadableClass
  beforeAll(async () => {
    reached = await load()
    Readable = reached.namespace.Readable
  }, 60_000)

  it('reads an array to its end, one chunk per element', async () => {
    expect(await collect(Readable.from(['a', 'b']))).toEqual(['a', 'b'])
  })

  it('is one function, reached from the namespace, the default export, node:stream and require()', () => {
    expect(typeof reached.namespace.Readable.from).toBe('function')
    expect(reached.byDefault).toBe(reached.required)
    expect(reached.requiredPrefixed).toBe(reached.required)
    for (const module of [reached.byDefault, reached.prefixed, reached.required, reached.requiredPrefixed]) {
      expect(module.Readable).toBe(Readable)
      expect(module.Readable.from).toBe(Readable.from)
    }
    expect(Readable.from.length).toBe(2)
  })

  it('works called off the class, and returns a Readable of the base class', async () => {
    const { from } = Readable
    expect(await collect(from(['d']))).toEqual(['d'])
    expect(Readable.from([])).toBeInstanceOf(Readable)
    class Sub extends (Readable as unknown as new () => object) {}
    expect((Sub as unknown as ReadableClass).from(['a'])).not.toBeInstanceOf(Sub)
  })

  it('reads an empty array as an empty stream', async () => {
    expect(await collect(Readable.from([]))).toEqual([])
  })

  it('is in object mode with a highWaterMark of 1 unless the options say otherwise', async () => {
    const plain = Readable.from(['a'])
    expect([plain._readableState.objectMode, plain._readableState.highWaterMark]).toEqual([true, 1])
    expect(Readable.from(['a'], { highWaterMark: 3 })._readableState.highWaterMark).toBe(3)
    const bytes = Readable.from(['a'], { objectMode: false })
    expect([bytes._readableState.objectMode, bytes._readableState.highWaterMark]).toEqual([false, 1])
    const chunks = await collect(bytes)
    expect(chunks.map((chunk) => [ArrayBuffer.isView(chunk), String(chunk)])).toEqual([[true, 'a']])
    expect(await collect(Readable.from([reached.Buffer.from('hi')], { objectMode: false, encoding: 'utf8' }))).toEqual(['hi'])
  })

  it('reads a string as one chunk, in object mode with the default highWaterMark', async () => {
    const readable = Readable.from('abc')
    expect([readable._readableState.objectMode, readable._readableState.highWaterMark]).toEqual([true, 16])
    expect(await collect(readable)).toEqual(['abc'])
    const bytes = await collect(Readable.from('abc', { objectMode: false }))
    expect(bytes.map((chunk) => [ArrayBuffer.isView(chunk), String(chunk)])).toEqual([[true, 'abc']])
  })

  it('reads a Buffer as one chunk, and a plain Uint8Array one number at a time', async () => {
    const chunks = await collect(Readable.from(reached.Buffer.from('xyz')))
    expect(chunks.map((chunk) => [reached.Buffer.isBuffer(chunk), String(chunk)])).toEqual([[true, 'xyz']])
    expect(await collect(Readable.from(new Uint8Array([1, 2])))).toEqual([1, 2])
  })

  it('reads a sync generator, a Set, an async generator, and awaits a promise among sync values', async () => {
    expect(await collect(Readable.from((function * () { yield 'x'; yield 'y' })()))).toEqual(['x', 'y'])
    expect(await collect(Readable.from(new Set([1, 2])))).toEqual([1, 2])
    expect(await collect(Readable.from((async function * () { yield 1; yield 2 })()))).toEqual([1, 2])
    expect(await collect(Readable.from([Promise.resolve(1), 2]))).toEqual([1, 2])
  })

  it('refuses what is not iterable with Node\'s error, an object with only next() among them', () => {
    const cases: Array<[unknown, string]> = [
      [undefined, 'Received undefined'],
      [null, 'Received null'],
      [42, 'Received type number (42)'],
      [{}, 'Received an instance of Object'],
      [{ next: () => ({ done: true }) }, 'Received an instance of Object']
    ]
    for (const [value, received] of cases) {
      const error = thrown(() => Readable.from(value))
      expect(error).toBeInstanceOf(TypeError)
      expect(error).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE', message: `The "iterable" argument must be an instance of Iterable. ${received}` })
    }
  })

  it('fails with ERR_STREAM_NULL_VALUES on a null element, from a sync or an async source', async () => {
    const fromArray = Readable.from(['a', null, 'b'])
    let caught: unknown
    fromArray.on('error', (error) => { caught = error })
    fromArray.on('data', () => {})
    await tick()
    expect(caught).toBeInstanceOf(TypeError)
    expect(caught).toMatchObject({ code: 'ERR_STREAM_NULL_VALUES', message: 'May not write null values to stream' })
    const fromAsync = Readable.from((async function * () { yield null })())
    const codes: unknown[] = []
    fromAsync.on('error', (error) => codes.push((error as { code?: unknown }).code))
    fromAsync.on('data', () => {})
    await tick()
    expect(codes).toEqual(['ERR_STREAM_NULL_VALUES'])
  })

  it('emits data, end and close in that order, and is destroyed once it ends', async () => {
    const readable = Readable.from(['a'])
    expect(await events(readable)).toEqual(['data:a', 'end', 'close'])
    expect(readable.destroyed).toBe(true)
  })

  it('emits the error an iterator throws after the chunks before it, then close', async () => {
    const readable = Readable.from((function * () { yield 1; throw new Error('boom') })())
    expect(await events(readable)).toEqual(['data:1', 'error:boom', 'close'])
    const rejected = Readable.from([Promise.reject(new Error('rej'))])
    expect(await events(rejected)).toEqual(['error:rej', 'close'])
  })

  it('calls the iterator\'s return when it is destroyed, sync or async, read or not', async () => {
    for (const kind of ['sync', 'async'] as const) {
      const { iterable, returned } = counted(kind)
      const readable = Readable.from(iterable)
      readable.once('data', () => { readable.pause() })
      await tick()
      readable.destroy()
      await tick()
      expect(returned()).toBe(1)
    }
    const { iterable, returned } = counted('sync')
    Readable.from(iterable).destroy()
    await tick()
    expect(returned()).toBe(1)
  })

  it('runs a generator\'s finally when it is destroyed', async () => {
    let finallyRan = false
    const readable = Readable.from((function * () { try { let at = 0; while (at < 1000) yield at++ } finally { finallyRan = true } })())
    readable.once('data', () => { readable.pause() })
    await tick()
    readable.destroy()
    await tick()
    expect(finallyRan).toBe(true)
  })

  it('throws the destroy error into a generator, which may catch it, and emits it', async () => {
    const seen: string[] = []
    const generator = (function * () {
      try { let at = 0; while (at < 1000) yield at++ } catch (error) { seen.push(`caught:${(error as Error).message}`) } finally { seen.push('finally') }
    })()
    const readable = Readable.from(generator)
    const emitted: string[] = []
    readable.on('error', (error) => emitted.push(`error:${(error as Error).message}`))
    readable.on('close', () => emitted.push('close'))
    readable.once('data', () => { readable.pause() })
    await tick()
    readable.destroy(new Error('stop'))
    await tick()
    expect(seen).toEqual(['caught:stop', 'finally'])
    expect(emitted).toEqual(['error:stop', 'close'])
  })

  it('calls return of an iterator with no throw when it is destroyed with an error', async () => {
    const calls: string[] = []
    const iterable = { [Symbol.iterator]: () => ({ next: () => ({ value: 1, done: false }), return: () => { calls.push('return'); return { done: true } } }) }
    const readable = Readable.from(iterable)
    const emitted: string[] = []
    readable.on('error', (error) => emitted.push((error as Error).message))
    readable.destroy(new Error('x'))
    await tick()
    expect(calls).toEqual(['return'])
    expect(emitted).toEqual(['x'])
  })

  it('emits the error a throwing return gives, then close', async () => {
    const iterable = { [Symbol.iterator]: () => ({ next: () => ({ value: 1, done: false }), return: () => { throw new Error('ret') } }) }
    const readable = Readable.from(iterable)
    const emitted: string[] = []
    readable.on('error', (error) => emitted.push((error as Error).message))
    readable.on('close', () => emitted.push('close'))
    readable.destroy()
    await tick()
    expect(emitted).toEqual(['ret', 'close'])
  })

  it('pushes nothing a pending next() resolves after the stream is destroyed', async () => {
    let resolveNext: (result: IteratorResult<string>) => void = () => {}
    let returned = 0
    const iterable = {
      [Symbol.asyncIterator]: () => ({
        next: async () => await new Promise<IteratorResult<string>>((resolve) => { resolveNext = resolve }),
        return: async () => { returned++; return { value: undefined, done: true } }
      })
    }
    const readable = Readable.from(iterable)
    const seen: string[] = []
    readable.on('data', (chunk) => seen.push(String(chunk)))
    readable.on('end', () => seen.push('end'))
    readable.on('close', () => seen.push('close'))
    await tick()
    readable.destroy()
    await tick()
    expect(returned).toBe(1)
    resolveNext({ value: 'late', done: false })
    await tick()
    expect(seen).toEqual(['close'])
  })

  it('gives a database\'s lines to a data listener and then ends, as a line-file store reads them', async () => {
    const lines = ['{"a":1}', '{"b":2}']
    const got: unknown[] = []
    await new Promise<void>((resolve, reject) => {
      const readable = Readable.from(lines)
      readable.on('data', (line) => got.push(line))
      readable.on('end', () => { resolve() })
      readable.on('error', reject)
    })
    expect(got).toEqual(lines)
  })
})
