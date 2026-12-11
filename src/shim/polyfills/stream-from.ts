// `Readable.from` for the page's `stream` (stream.ts). readable-stream 3's `browser` field puts a stub in its place
// that only throws, and its Node file takes neither a string nor a Buffer whole, nor closes the source when the stream
// is destroyed. This is written to what Node 24 does, measured (polyfills/tests/stream-from.test.ts):
//
// - a string or a Buffer is one chunk; anything else is iterated, its async iterator first, then its iterator, and a
//   value that is neither fails ERR_INVALID_ARG_TYPE before any stream is made (an object with only `next` too);
// - the stream is in object mode with a highWaterMark of 1 (16 for a string or a Buffer), and destroys itself once it
//   ends; the options argument overrides each;
// - a promise a sync iterator yields is awaited; a null value fails ERR_STREAM_NULL_VALUES;
// - destroying the stream closes the source: the error is thrown into it when it has `throw`, then `return` is
//   called; a failure of either is the error the stream emits, and nothing is pushed after it is destroyed.

import { Buffer } from 'buffer'
import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

/** The members of a readable-stream 3 Readable this file uses. */
export interface FromReadable {
  push: (chunk: unknown) => boolean
  destroy: (error?: Error) => unknown
  readonly destroyed: boolean
  _read: (size: number) => void
  _destroy: (error: Error | null, callback: (error?: Error | null) => void) => void
}

export type FromReadableClass = new (options: Record<string, unknown>) => FromReadable

interface Source {
  readonly iterator: Iterator<unknown> | AsyncIterator<unknown>
  readonly isAsync: boolean
}

function sourceOf (iterable: unknown): Source {
  const candidate = iterable as { [Symbol.asyncIterator]?: () => AsyncIterator<unknown>, [Symbol.iterator]?: () => Iterator<unknown> } | null | undefined
  if (candidate !== null && candidate !== undefined) {
    const asyncIterator = candidate[Symbol.asyncIterator]
    if (typeof asyncIterator === 'function') return { iterator: asyncIterator.call(candidate), isAsync: true }
    const syncIterator = candidate[Symbol.iterator]
    if (typeof syncIterator === 'function') return { iterator: syncIterator.call(candidate), isAsync: false }
  }
  throw invalidArgType('iterable', 'an instance of Iterable', iterable)
}

function isThenable (value: unknown): value is PromiseLike<unknown> {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && typeof (value as { then?: unknown }).then === 'function'
}

function nullValues (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_STREAM_NULL_VALUES', 'May not write null values to stream')
}

/** Closes the source of a destroyed stream: the error thrown into it first when it can take one, then its `return`. */
async function close (iterator: Source['iterator'], error: Error | null): Promise<void> {
  if (error !== null && typeof iterator.throw === 'function') {
    const thrownInto = await iterator.throw(error)
    await thrownInto?.value
    if (thrownInto?.done === true) return
  }
  if (typeof iterator.return === 'function') {
    const returned = await iterator.return()
    await returned?.value
  }
}

/** A Readable of `Readable` over `iterable`, as Node's `Readable.from(iterable, options)`. */
export function readableFrom (Readable: FromReadableClass, iterable: unknown, options?: object): FromReadable {
  if (typeof iterable === 'string' || Buffer.isBuffer(iterable)) {
    return new Readable({
      objectMode: true,
      autoDestroy: true,
      ...options,
      read (this: FromReadable) {
        this.push(iterable)
        this.push(null)
      }
    })
  }
  const { iterator, isAsync } = sourceOf(iterable)
  const readable = new Readable({ objectMode: true, highWaterMark: 1, autoDestroy: true, ...options })
  // Set while a read is under way, so a second _read before the first step settles asks the source nothing.
  let reading = false

  async function pump (): Promise<void> {
    try {
      for (;;) {
        const step = isAsync ? await (iterator as AsyncIterator<unknown>).next() : (iterator as Iterator<unknown>).next()
        if (readable.destroyed) return
        if (step.done === true) {
          readable.push(null)
          return
        }
        const value = !isAsync && isThenable(step.value) ? await step.value : step.value
        if (readable.destroyed) return
        if (value === null) throw nullValues()
        if (!readable.push(value)) {
          reading = false
          return
        }
      }
    } catch (error) {
      readable.destroy(error as Error)
    }
  }

  readable._read = () => {
    if (reading) return
    reading = true
    void pump()
  }
  readable._destroy = (error, callback) => {
    close(iterator, error).then(
      () => { queueMicrotask(() => { callback(error) }) },
      (failure: unknown) => { queueMicrotask(() => { callback((failure as Error | null | undefined) ?? error) }) }
    )
  }
  return readable
}
