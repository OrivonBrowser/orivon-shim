// The Zstd members of `zlib`, against Node 24.11.1's own beside them: the bytes a call makes, the streams' output and
// events, and every error an option or a damaged input raises. The engine is the reference library, so output is
// compared byte for byte, not only round-tripped.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import * as shim from '../../polyfills/zlib.js'
import shimDefault from '../../polyfills/zlib.js'

type Zlib = typeof import('node:zlib')
const node = createRequire(import.meta.url)('node:zlib') as Zlib
const mine = shim as unknown as Zlib

/** Bytes that compress in a way that exercises matches, literals and long runs: repeated words, a counter, and noise. */
function sample (size: number, seed = 1): Buffer {
  const out = Buffer.alloc(size)
  let state = seed >>> 0
  const next = (): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state }
  const words = ['alpha ', 'beta ', 'gamma ', 'delta ', 'zstd ', 'orivon ', 'frame ', 'block ']
  let at = 0
  while (at < size) {
    const kind = next() % 8
    if (kind < 4) {
      const word = words[next() % words.length]!
      at += out.write(word, at)
    } else if (kind < 6) {
      const run = Math.min(size - at, 1 + (next() % 200))
      out.fill(next() & 0xFF, at, at + run)
      at += run
    } else {
      const noise = Math.min(size - at, 1 + (next() % 64))
      for (let i = 0; i < noise; i++) out[at + i] = next() >>> 24
      at += noise
    }
  }
  return out
}

interface Failure { name: string, code: unknown, errno: unknown, message: string }
type Outcome = { ok: string } | { error: Failure }

/** What a synchronous call does: its bytes, or the error's shape. */
function outcome (run: () => unknown): Outcome {
  try {
    const result = run()
    return { ok: Buffer.from(result as Uint8Array).toString('hex') }
  } catch (error) {
    const e = error as Error & { code?: unknown, errno?: unknown }
    return { error: { name: e.name, code: e.code, errno: e.errno, message: e.message } }
  }
}

/** The same call on Node's zlib and the shim's, which must agree. */
function same (call: (z: Zlib) => unknown): void {
  expect(outcome(() => call(mine))).toEqual(outcome(() => call(node)))
}

const tiny = Buffer.from('hello hello hello hello world world world')

describe('the one-shot functions make Node\'s bytes', () => {
  const inputs: Array<[string, Buffer]> = [
    ['empty', Buffer.alloc(0)],
    ['one byte', Buffer.from('a')],
    ['text', tiny],
    ['zeros', Buffer.alloc(100000)],
    ['mixed 300 KB', sample(300_000, 7)],
    ['mixed 2 MB', sample(2_000_000, 11)]
  ]
  for (const [label, input] of inputs) {
    for (const level of [undefined, -5, 1, 3, 9, 19]) {
      it(`${label}, level ${String(level)}`, () => {
        const options = level === undefined ? {} : { params: { 100: level } }
        const expected = node.zstdCompressSync(input, options)
        const made = mine.zstdCompressSync(input, options)
        expect(Buffer.from(made).equals(expected)).toBe(true)
        expect(Buffer.from(mine.zstdDecompressSync(expected)).equals(input)).toBe(true)
      })
    }
  }

  it('honours every compression parameter as Node does', () => {
    const input = sample(200_000, 3)
    const cases: Array<Record<number, number | boolean>> = [
      { 101: 12 }, { 101: 18 }, { 102: 12 }, { 103: 12 }, { 104: 2 }, { 105: 5 }, { 106: 64 }, { 107: 1 }, { 107: 9, 100: 19 },
      { 160: 1 }, { 160: 1, 161: 20, 162: 64, 163: 4, 164: 7 }, { 200: 0 }, { 201: 1 }, { 201: true }, { 202: 0 },
      { 100: 5, 101: 14, 201: 1 }, { 400: 2 }, { 401: 600_000 }, { 402: 3 }
    ]
    for (const params of cases) same((z) => z.zstdCompressSync(input, { params }))
  })

  it('honours every decompression parameter as Node does', () => {
    const framed = node.zstdCompressSync(sample(100_000, 5), { params: { 101: 17 } })
    for (const windowLogMax of [10, 16, 17, 18, 27, 30, 31]) same((z) => z.zstdDecompressSync(framed, { params: { 100: windowLogMax } }))
  })

  it('takes a string, a Buffer, a view of any kind and an ArrayBuffer as input, as Node does', () => {
    const bytes = tiny
    for (const input of ['hello', bytes, new Uint8Array(bytes), new DataView(new Uint8Array(bytes).buffer), new Uint16Array(4), new Uint8Array(bytes).buffer]) {
      same((z) => z.zstdCompressSync(input as never))
    }
    for (const input of [1, null, undefined, {}, [], true, Symbol.for('s')]) same((z) => z.zstdCompressSync(input as never))
    same((z) => z.zstdDecompressSync('not a string' as never))
  })

  it('returns the engine with the buffer when info is set', () => {
    const result = mine.zstdCompressSync(tiny, { info: true }) as unknown as { buffer: Buffer, engine: object }
    const expected = node.zstdCompressSync(tiny, { info: true }) as unknown as { buffer: Buffer, engine: object }
    expect(Object.keys(result)).toEqual(Object.keys(expected))
    expect(Buffer.from(result.buffer).equals(expected.buffer)).toBe(true)
    expect(result.engine.constructor.name).toBe(expected.engine.constructor.name)
  })
})

describe('a damaged or foreign input fails as it does in Node', () => {
  const frame = node.zstdCompressSync(sample(50_000, 9), { params: { 201: 1 } })
  const cases: Array<[string, Buffer]> = [
    ['garbage', Buffer.from('this is not zstd at all')],
    ['an empty input', Buffer.alloc(0)],
    ['a truncated frame', frame.subarray(0, frame.length - 20)],
    ['a frame cut inside its header', frame.subarray(0, 6)],
    ['a flipped checksum', Buffer.concat([frame.subarray(0, frame.length - 1), Buffer.from([frame[frame.length - 1]! ^ 0xFF])])],
    ['a flipped block byte', Buffer.concat([frame.subarray(0, 40), Buffer.from([frame[40]! ^ 0x55]), frame.subarray(41)])],
    ['a second frame after the first', Buffer.concat([frame, frame])],
    ['junk after the frame', Buffer.concat([frame, Buffer.from('junk')])],
    ['a skippable frame first', Buffer.concat([Buffer.from([0x50, 0x2A, 0x4D, 0x18, 3, 0, 0, 0, 1, 2, 3]), frame])],
    ['the magic number alone', Buffer.from([0x28, 0xB5, 0x2F, 0xFD])],
    ['a gzip stream', node.gzipSync(tiny)]
  ]
  for (const [label, input] of cases) {
    it(label, () => {
      same((z) => z.zstdDecompressSync(input))
      same((z) => z.zstdDecompressSync(input, { rejectGarbageAfterEnd: true } as never))
    })
  }

  it('is reported through the callback of the asynchronous function', async () => {
    const run = (z: Zlib): Promise<Outcome> => new Promise((resolve) => {
      z.zstdDecompress(Buffer.from('this is not zstd at all'), (error, result) => {
        const e = error as (Error & { code?: unknown, errno?: unknown }) | null
        resolve(e === null ? { ok: Buffer.from(result).toString('hex') } : { error: { name: e.name, code: e.code, errno: e.errno, message: e.message } })
      })
    })
    expect(await run(mine)).toEqual(await run(node))
  })
})

describe('the options of a stream are taken or refused as Node does', () => {
  const bad: unknown[] = [undefined, null, NaN, Infinity, -Infinity, -1, 0, 1, 1.5, 2 ** 32, 2 ** 53, '1', true, {}, [], 10n]
  it('params: keys', () => {
    for (const key of ['-1', '403', '9999', 'x', '1.5', '', '0x10', '01', ' 5', '1e2', '100', '101']) {
      same((z) => z.zstdCompressSync(tiny, { params: { [key]: 1 } }))
      same((z) => z.zstdDecompressSync(node.zstdCompressSync(tiny), { params: { [key]: 1 } }))
    }
    same((z) => z.zstdCompressSync(tiny, { params: { 1: 1, '01': 1 } as never }))
    same((z) => z.zstdCompressSync(tiny, { params: [1, 2] as never }))
    same((z) => z.zstdCompressSync(tiny, { params: 'x' as never }))
  })
  it('params: values', () => {
    for (const value of bad) same((z) => z.zstdCompressSync(tiny, { params: { 100: value as number } }))
    for (const value of [-(2 ** 31), -(2 ** 31) - 1, 2 ** 31 - 1, 2 ** 31, 2 ** 32 + 3, 1e12, -1e12, 4294967295, 4294967294]) {
      same((z) => z.zstdCompressSync(tiny, { params: { 100: value } }))
      same((z) => z.zstdCompressSync(tiny, { params: { 101: value } }))
    }
  })
  it('pledgedSrcSize', () => {
    for (const value of [...bad, 41, 40, 42, 0.9, -0.5, -0, 1e30, 2 ** 63, 2 ** 64, -(2 ** 63)]) {
      same((z) => z.zstdCompressSync(tiny, { pledgedSrcSize: value } as never))
      same((z) => z.zstdCompressSync(Buffer.alloc(0), { pledgedSrcSize: value } as never))
      same((z) => z.zstdDecompressSync(node.zstdCompressSync(tiny), { pledgedSrcSize: value } as never))
    }
  })
  it('dictionary', () => {
    const dictionary = Buffer.from('hello world hello world dictionary content of some size 0123456789')
    const framed = node.zstdCompressSync(tiny, { dictionary })
    const badMagic = Buffer.concat([Buffer.from([0x37, 0xA4, 0x30, 0xEC]), Buffer.alloc(40, 7)])
    for (const value of [dictionary, new Uint8Array(dictionary), new Uint16Array(8), new DataView(dictionary.buffer, dictionary.byteOffset, 10), dictionary.buffer.slice(0, 8), 'text', 5, null, undefined, Buffer.alloc(0), badMagic]) {
      same((z) => z.zstdCompressSync(tiny, { dictionary: value as never }))
      same((z) => z.zstdDecompressSync(framed, { dictionary: value as never }))
    }
    expect(Buffer.from(mine.zstdDecompressSync(framed, { dictionary })).toString()).toBe(tiny.toString())
    same((z) => z.zstdDecompressSync(framed))
  })
  it('chunkSize, flush, finishFlush, maxOutputLength', () => {
    const input = sample(40_000, 2)
    for (const chunkSize of [undefined, NaN, 63, 64, 65, 1000, 1 << 20, Infinity, '64', null, -64]) same((z) => z.zstdCompressSync(input, { chunkSize: chunkSize as number }))
    for (const flush of [undefined, -1, 0, 1, 2, 3, 1.5, '1', null, NaN]) {
      same((z) => z.zstdCompressSync(input, { flush: flush as number }))
      same((z) => z.zstdCompressSync(input, { finishFlush: flush as number }))
    }
    for (const maxOutputLength of [undefined, 0, 1, 10, 100, 1000, 2 ** 40, NaN, '5', -1]) {
      same((z) => z.zstdCompressSync(input, { maxOutputLength: maxOutputLength as number }))
      same((z) => z.zstdDecompressSync(node.zstdCompressSync(input), { maxOutputLength: maxOutputLength as number }))
    }
  })
  it('an option object that is not an object', () => {
    for (const options of [null, undefined, 0, 1, 'x', true, [], () => 1]) same((z) => z.zstdCompressSync(tiny, options as never))
  })
})

describe('the shape of the classes and functions is Node\'s', () => {
  it('has the eight names, as the default export and as named exports', () => {
    const names = ['ZstdCompress', 'ZstdDecompress', 'createZstdCompress', 'createZstdDecompress', 'zstdCompress', 'zstdDecompress', 'zstdCompressSync', 'zstdDecompressSync']
    for (const name of names) {
      expect(typeof (shim as unknown as Record<string, unknown>)[name]).toBe('function')
      expect((shimDefault as unknown as Record<string, unknown>)[name]).toBe((shim as unknown as Record<string, unknown>)[name])
      expect(typeof (node as unknown as Record<string, unknown>)[name]).toBe('function')
    }
  })

  it('gives each the descriptor it has in Node, on the module object', () => {
    const names = ['ZstdCompress', 'ZstdDecompress', 'createZstdCompress', 'createZstdDecompress', 'zstdCompress', 'zstdDecompress', 'zstdCompressSync', 'zstdDecompressSync']
    for (const name of names) {
      const ours = Object.getOwnPropertyDescriptor(shimDefault, name)
      const theirs = Object.getOwnPropertyDescriptor(node, name)
      expect(ours?.enumerable, name).toBe(theirs?.enumerable)
      expect(ours?.configurable, name).toBe(theirs?.configurable)
      expect(ours?.writable, name).toBe(theirs?.writable)
    }
  })

  it('names and counts them as Node does', () => {
    for (const name of ['createZstdCompress', 'createZstdDecompress', 'zstdCompress', 'zstdDecompress', 'zstdCompressSync', 'zstdDecompressSync'] as const) {
      expect(mine[name].name).toBe(node[name].name)
      expect(mine[name].length).toBe(node[name].length)
    }
    expect(mine.ZstdCompress.name).toBe(node.ZstdCompress.name)
    expect(mine.ZstdCompress.length).toBe(node.ZstdCompress.length)
  })

  it('chains ZstdCompress to Zstd, ZlibBase and Transform', () => {
    const chain = (z: Zlib): string[] => {
      const names: string[] = []
      for (let proto = Object.getPrototypeOf(new z.ZstdCompress()) as object | null; proto !== null; proto = Object.getPrototypeOf(proto)) names.push((proto as { constructor: { name: string } }).constructor.name)
      return names.slice(0, 4)
    }
    expect(chain(mine).slice(0, 2)).toEqual(chain(node).slice(0, 2))
    expect(chain(mine)[3]).toBe(chain(node)[3])
  })

  it('is an instance of the class a Node app checks for, and refuses a call without new, as a class does', () => {
    expect(mine.createZstdCompress()).toBeInstanceOf(mine.ZstdCompress)
    expect(mine.createZstdDecompress()).toBeInstanceOf(mine.ZstdDecompress)
    expect(() => (mine.ZstdCompress as unknown as () => void)()).toThrow(TypeError)
    expect(() => (node.ZstdCompress as unknown as () => void)()).toThrow(TypeError)
  })

  it('has the fields of a stream Node makes', () => {
    const fields = (z: Zlib): Array<[string, unknown]> => {
      const stream = z.createZstdCompress() as unknown as Record<string, unknown>
      return ['bytesWritten', '_chunkSize', '_defaultFlushFlag', '_finishFlushFlag', '_defaultFullFlushFlag', '_info', '_maxOutputLength', '_rejectGarbageAfterEnd', '_outOffset', '_closed']
        .map((key) => [key, stream[key]])
    }
    expect(fields(mine)).toEqual(fields(node))
    const stream = mine.createZstdCompress() as unknown as { _writeState: Uint32Array, _handle: object | null, close: () => void }
    expect(stream._writeState).toBeInstanceOf(Uint32Array)
    expect(stream._writeState.length).toBe(2)
    expect(stream._handle).not.toBeNull()
    stream.close()
    expect(stream._handle).toBeNull()
  })

  it('answers a reset as Node does, and a reset after close the same way', () => {
    const run = (z: Zlib): Outcome[] => {
      const stream = z.createZstdCompress() as unknown as { reset: () => void, close: () => void }
      const first = outcome(() => { const value = stream.reset(); return Buffer.from(String(value)) })
      stream.close()
      return [first, outcome(() => stream.reset() as never)]
    }
    expect(run(mine)).toEqual(run(node))
  })
})
