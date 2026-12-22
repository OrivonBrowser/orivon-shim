// What Node's Web Streams have that a browser's may lack: `ReadableStream.from` and the `brotli` format of
// `CompressionStream` and `DecompressionStream`. `from` is defined on the engine's own class, so the global has it too;
// the two compression classes are subclasses that hand `brotli` to the shim's zlib through Node's stream adapters and
// every other format to the engine.

import { inspectValue } from '../net/inspect-value.js'
import { codedError } from '../node-errors.js'
import { createBrotliCompress, createBrotliDecompress } from './brotli.js'
import { newReadableWritablePairFromDuplex } from './stream-web.js'

type AnyIterator = Iterator<unknown> | AsyncIterator<unknown>

const invalidNext = (): TypeError => codedError(TypeError, 'ERR_INVALID_STATE', 'Invalid state: The promise returned by the iterator.next() method must fulfill with an object')

/** The spec's GetIterator for `from`: the async iterator, else the sync one. */
function iteratorOf (source: unknown): { iterator: AnyIterator, sync: boolean } {
  const held = source as { [Symbol.asyncIterator]?: unknown, [Symbol.iterator]?: unknown }
  const asyncMethod = held[Symbol.asyncIterator]
  const method = asyncMethod ?? held[Symbol.iterator]
  if (typeof method !== 'function') {
    const shown = typeof source === 'object' ? inspectValue(source) : String(source)
    throw codedError(TypeError, 'ERR_ARG_NOT_ITERABLE', `${shown} must be iterable`)
  }
  const iterator = Reflect.apply(method, source, []) as AnyIterator
  if (typeof iterator !== 'object' || iterator === null) throw codedError(TypeError, 'ERR_ARG_NOT_ITERABLE', 'The iterator method must return an object')
  return { iterator, sync: asyncMethod === undefined || asyncMethod === null }
}

function readableFrom (Engine: typeof ReadableStream, source: unknown): ReadableStream<unknown> {
  const { iterator, sync } = iteratorOf(source)
  const next = iterator.next
  return new Engine<unknown>({
    async pull (controller) {
      const step = await Reflect.apply(next, iterator, []) as IteratorResult<unknown>
      if (typeof step !== 'object' || step === null) throw invalidNext()
      if (step.done === true) { controller.close(); return }
      if (!sync) { controller.enqueue(step.value); return }
      // As an async-from-sync iterator: the value is awaited, and a rejected one closes the iterator.
      try {
        controller.enqueue(await step.value)
      } catch (error) {
        iterator.return?.()
        throw error
      }
    },
    async cancel (reason) {
      const close = iterator.return
      if (close === undefined || close === null) return
      const result = await Reflect.apply(close, iterator, [reason]) as unknown
      if (typeof result !== 'object' || result === null) throw codedError(TypeError, 'ERR_INVALID_STATE', 'Invalid state: The promise returned by the iterator.return() method must fulfill with an object')
    }
  }, { highWaterMark: 0 })
}

/** Defines `from` on a `ReadableStream` that has none. */
export function addReadableStreamFrom (Engine: typeof ReadableStream): void {
  const target = Engine as unknown as Record<string, unknown>
  if (typeof target['from'] === 'function') return
  const from = { from (source: unknown): ReadableStream<unknown> { return readableFrom(Engine, source) } }.from
  Object.defineProperty(Engine, 'from', { value: from, writable: true, enumerable: true, configurable: true })
}

type Pair = { readable: ReadableStream, writable: WritableStream }

/** The pair's writable, taking any view as Node's zlib does: the page's Node streams take a Uint8Array only. */
function takingViews (writable: WritableStream): WritableStream {
  const writer = writable.getWriter()
  return new WritableStream({
    write (chunk: unknown) {
      const bytes = ArrayBuffer.isView(chunk) && !(chunk instanceof Uint8Array) ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) : chunk
      return writer.write(bytes)
    },
    close: () => writer.close(),
    abort: (reason: unknown) => writer.abort(reason)
  })
}
type Engine = new (format: CompressionFormat) => Pair

/** `Engine` itself where it takes `brotli`, else a subclass of it that does. */
function withBrotli<T extends Engine> (Base: T, name: string, brotli: () => unknown): T {
  try {
    void new Base('brotli' as CompressionFormat)
    return Base
  } catch { /* the engine has no such format */ }
  const Named = class extends (Base as unknown as Engine) {
    constructor (format: CompressionFormat) {
      const wanted = (format as string) === 'brotli'
      super(wanted ? 'gzip' : format)
      if (!wanted) return
      const pair = newReadableWritablePairFromDuplex(brotli() as never) as Pair
      // orivon:locked-global -- the two ends of one brotli stream instance of the shim's classes, never a page global
      Object.defineProperties(this, {
        readable: { value: pair.readable, enumerable: true, configurable: true, writable: false },
        writable: { value: takingViews(pair.writable), enumerable: true, configurable: true, writable: false }
      })
    }

    /** A stream the page built with the global class is an instance of this one too. */
    static override [Symbol.hasInstance] (value: unknown): boolean { return value instanceof Base }
  }
  Object.defineProperty(Named, 'name', { value: name })
  return Named as unknown as T
}

export const compressionStreamWithBrotli = (Base: typeof CompressionStream): typeof CompressionStream =>
  withBrotli(Base as unknown as Engine, 'CompressionStream', () => createBrotliCompress()) as unknown as typeof CompressionStream

export const decompressionStreamWithBrotli = (Base: typeof DecompressionStream): typeof DecompressionStream =>
  withBrotli(Base as unknown as Engine, 'DecompressionStream', () => createBrotliDecompress()) as unknown as typeof DecompressionStream
