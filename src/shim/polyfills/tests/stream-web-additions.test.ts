// `ReadableStream.from` and the `brotli` compression format where an engine lacks them (stream-web-additions.ts): each
// case runs on Node's own classes and on a stand-in engine without the two, and compares what they did.

import { brotliDecompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { addReadableStreamFrom, compressionStreamWithBrotli, decompressionStreamWithBrotli } from '../stream-web-additions.js'

const NativeReadable = ReadableStream

/** Node's class without its `from`. */
class Lacking<R> extends NativeReadable<R> {}
Object.defineProperty(Lacking, 'from', { value: undefined, writable: true, configurable: true })
addReadableStreamFrom(Lacking as unknown as typeof ReadableStream)
const added = (Lacking as unknown as typeof ReadableStream & { from: (source: unknown) => ReadableStream }).from
const native = (NativeReadable as unknown as { from: (source: unknown) => ReadableStream }).from.bind(NativeReadable)

async function read (stream: ReadableStream): Promise<unknown[]> {
  const out: unknown[] = []
  const reader = stream.getReader()
  try {
    for (;;) {
      const step = await reader.read()
      if (step.done) return out
      out.push(step.value)
    }
  } catch (error) {
    out.push([(error as Error).name, (error as { code?: string }).code, (error as Error).message])
    return out
  }
}

/** The answer of `from` for a source built afresh for each side, or the error it threw. */
async function answers (make: () => unknown): Promise<[unknown, unknown]> {
  const one = async (from: (source: unknown) => ReadableStream): Promise<unknown> => {
    try { return await read(from(make())) } catch (error) { return ['threw', (error as Error).name, (error as { code?: string }).code] }
  }
  return [await one(added), await one(native)]
}

describe('ReadableStream.from where the engine has none', () => {
  it.each([
    ['an array', () => [1, 2, 3]],
    ['a string', () => 'ab'],
    ['an array of promises', () => [Promise.resolve(1), 2]],
    ['a rejected value', () => [1, Promise.reject(new Error('boom'))]],
    ['an async generator', () => (async function * () { yield 1; yield 2 })()],
    ['a generator that throws', () => (function * () { yield 1; throw new Error('gone') })()],
    ['a next() that is no object', () => ({ [Symbol.asyncIterator]: () => ({ next: async () => 5 }) })],
    ['null', () => null],
    ['a number', () => 5],
    ['a plain object', () => ({})]
  ] as Array<[string, () => unknown]>)('answers as Node does: %s', async (_name, make) => {
    const [page, node] = await answers(make)
    expect(page).toEqual(node)
  })

  it('pulls nothing before a read, and a cancel closes the iterator, as Node does', async () => {
    const run = async (from: (source: unknown) => ReadableStream): Promise<unknown[]> => {
      const log: unknown[] = []
      const source = (function * () { try { log.push('pulled'); yield 1; yield 2 } finally { log.push('closed') } })()
      const stream = from(source)
      await new Promise((resolve) => setTimeout(resolve, 5))
      log.push('idle')
      const reader = stream.getReader()
      log.push(await reader.read())
      await reader.cancel('enough')
      return log
    }
    expect(await run(added)).toEqual(await run(native))
  })

  it('keeps Node\'s name, arity and descriptor, and leaves an engine\'s own `from` alone', () => {
    expect([added.name, added.length]).toEqual([native.name.replace('bound ', ''), 1])
    expect(Object.getOwnPropertyDescriptor(Lacking, 'from')).toMatchObject({ writable: true, enumerable: true, configurable: true })
    const own = NativeReadable as unknown as { from: unknown }
    const before = own.from
    addReadableStreamFrom(NativeReadable)
    expect(own.from).toBe(before)
  })
})

/** An engine that has no `brotli`, over Node's own class. */
function lacking<T extends typeof CompressionStream | typeof DecompressionStream> (Base: T): T {
  return class extends (Base as unknown as new (format: string) => object) {
    constructor (format: string) {
      if (format === 'brotli') throw new TypeError('Unsupported compression format')
      super(format)
    }
  } as unknown as T
}

async function through (stream: { readable: ReadableStream, writable: WritableStream }, chunk: unknown): Promise<unknown> {
  const writer = stream.writable.getWriter()
  const out = new Response(stream.readable).arrayBuffer()
  writer.write(chunk).catch(() => {})
  try {
    await writer.close()
    return Buffer.from(await out)
  } catch (error) {
    out.catch(() => {})
    return [(error as Error).name, (error as { code?: string }).code, (error as Error).message]
  }
}

describe('brotli where the engine lacks it', () => {
  const BaseCompression = lacking(CompressionStream)
  const Compression = compressionStreamWithBrotli(BaseCompression)
  const Decompression = decompressionStreamWithBrotli(lacking(DecompressionStream))

  it('compresses and decompresses what Node\'s classes do, with Node\'s errors for a chunk it refuses', async () => {
    for (const chunk of [new TextEncoder().encode('hello hello'), new DataView(new TextEncoder().encode('dv').buffer), 'str']) {
      const out = await through(new Compression('brotli' as CompressionFormat), chunk) as Buffer
      const plain = brotliDecompressSync(out)
      expect(plain.toString()).toBe(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk as never))
      expect(await through(new Decompression('brotli' as CompressionFormat), out)).toEqual(plain)
    }
    for (const chunk of [new ArrayBuffer(2), 5]) {
      // Name and code are Node's; the words are those of the page's Node streams.
      const refusal = async (stream: CompressionStream): Promise<unknown> => (await through(stream, chunk) as string[]).slice(0, 2)
      expect(await refusal(new Compression('brotli' as CompressionFormat))).toEqual(await refusal(new CompressionStream('brotli' as CompressionFormat)))
    }
  })

  it('leaves the other formats to the engine, and is what `instanceof` and its own name say it is', async () => {
    const gzip = new Compression('gzip')
    expect(gzip).toBeInstanceOf(BaseCompression)
    expect(new BaseCompression('gzip')).toBeInstanceOf(Compression)
    expect(new Compression('brotli' as CompressionFormat)).toBeInstanceOf(Compression)
    expect(Compression.name).toBe('CompressionStream')
    const out = await through(gzip, new TextEncoder().encode('x')) as Buffer
    expect(out.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]))
  })

  it('is the engine\'s own class where the engine takes brotli', () => {
    expect(compressionStreamWithBrotli(CompressionStream)).toBe(CompressionStream)
    expect(decompressionStreamWithBrotli(DecompressionStream)).toBe(DecompressionStream)
  })
})
