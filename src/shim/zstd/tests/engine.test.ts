// The engine under the stream classes: its bounds against Node's, a host that cannot compile WebAssembly
// synchronously, the memory a stream gives back, and an input large enough to need many output blocks.

import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as shim from '../../polyfills/zlib.js'
import { loadZstdEngine } from '../engine.js'
import { sample } from './support/scenarios.js'

type Zlib = typeof import('node:zlib')
const node = createRequire(import.meta.url)('node:zlib') as Zlib
const mine = shim as unknown as Zlib
const tiny = Buffer.from('hello hello hello hello world world world')

interface Failure { name: string, code: unknown, message: string }
function outcome (run: () => unknown): { ok: string } | { error: Failure } {
  try {
    return { ok: Buffer.from(run() as Uint8Array).toString('hex') }
  } catch (error) {
    const e = error as Error & { code?: unknown }
    return { error: { name: e.name, code: e.code, message: e.message } }
  }
}

afterEach(() => { vi.resetModules() })

describe('the bounds of every parameter', () => {
  const compress = Object.entries(node.constants).filter(([name]) => name.startsWith('ZSTD_c_'))
  const decompress = Object.entries(node.constants).filter(([name]) => name.startsWith('ZSTD_d_'))

  /** The bounds the library of the engine reports for a parameter. */
  async function boundsOf (key: number, side: 'c' | 'd'): Promise<{ lower: number, upper: number }> {
    const engine = await loadZstdEngine()
    const result = engine.alloc(12)
    if (side === 'c') engine.exports.ZSTD_cParam_getBounds(result, key)
    else engine.exports.ZSTD_dParam_getBounds(result, key)
    const view = engine.view()
    const bounds = { error: view.getUint32(result, true), lower: view.getInt32(result + 4, true), upper: view.getInt32(result + 8, true) }
    engine.free(result)
    expect(bounds.error).toBe(0)
    return bounds
  }

  /** The values around a parameter's bounds, within an int32 and never -1 (which the stream class leaves unset). */
  function around (lower: number, upper: number): number[] {
    const values = new Set<number>()
    for (const base of [lower, upper, 0]) for (const delta of [-2, -1, 0, 1, 2]) values.add(Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, base + delta)))
    values.delete(-1)
    return [...values]
  }

  it('compression: every value at, and either side of, each bound is taken or refused as Node does', async () => {
    const different: string[] = []
    for (const [name, key] of compress) {
      const { lower, upper } = await boundsOf(key, 'c')
      for (const value of [...around(lower, upper), ...around(0, 31), 2 ** 31 - 1]) {
        const call = (z: Zlib): unknown => z.zstdCompressSync(tiny, { params: { [key]: value } })
        if (JSON.stringify(outcome(() => call(mine))) !== JSON.stringify(outcome(() => call(node)))) different.push(`${name}=${String(value)}`)
      }
    }
    expect(different).toEqual([])
  })

  it('decompression: every value at, and either side of, each bound is taken or refused as Node does', async () => {
    const framed = node.zstdCompressSync(tiny)
    const different: string[] = []
    for (const [name, key] of decompress) {
      const { lower, upper } = await boundsOf(key, 'd')
      for (const value of [...around(lower, upper), ...around(0, 31)]) {
        const call = (z: Zlib): unknown => z.zstdDecompressSync(framed, { params: { [key]: value } })
        if (JSON.stringify(outcome(() => call(mine))) !== JSON.stringify(outcome(() => call(node)))) different.push(`${name}=${String(value)}`)
      }
    }
    expect(different).toEqual([])
  })

  it('has a bound for every parameter Node names', async () => {
    expect(compress.length).toBe(19)
    expect(decompress.length).toBe(1)
    for (const [, key] of compress) await boundsOf(key, 'c')
    for (const [, key] of decompress) await boundsOf(key, 'd')
  })
})

describe('a host that refuses to compile WebAssembly synchronously', () => {
  const RealModule = WebAssembly.Module
  const refuse = function (): never { throw new RangeError('WebAssembly.Compile is disallowed on the main thread, if the buffer size is larger than 4KB. Use WebAssembly.compile, or compile on a worker thread.') }

  it('refuses a synchronous call by name, runs the asynchronous ones, and then runs the synchronous ones too', async () => {
    vi.resetModules()
    ;(WebAssembly as unknown as { Module: unknown }).Module = refuse
    try {
      const fresh = await import('../../polyfills/zlib.js') as unknown as Zlib
      expect(() => fresh.zstdCompressSync(tiny)).toThrow(/zstd engine is WebAssembly and this host refuses to compile it synchronously/)
      expect(() => fresh.zstdDecompressSync(node.zstdCompressSync(tiny))).toThrow(/Await one asynchronous zstd call first/)
      expect(() => fresh.zstdCompressSync(tiny)).toThrow(/synchronously/)

      // A stream made while the engine is not loaded is built without it and loads it at its first write.
      const stream = fresh.createZstdCompress()
      const parts: Buffer[] = []
      stream.on('data', (chunk: Buffer) => parts.push(Buffer.from(chunk)))
      await new Promise<void>((resolve, reject) => {
        stream.on('end', () => resolve())
        stream.on('error', reject)
        stream.end(tiny)
      })
      expect(node.zstdDecompressSync(Buffer.concat(parts)).equals(tiny)).toBe(true)

      ;(WebAssembly as unknown as { Module: unknown }).Module = RealModule
      expect(Buffer.from(fresh.zstdCompressSync(tiny)).equals(node.zstdCompressSync(tiny))).toBe(true)
    } finally {
      ;(WebAssembly as unknown as { Module: unknown }).Module = RealModule
    }
  })

  it('reports an option the engine cannot take through the stream, once it has loaded', async () => {
    vi.resetModules()
    ;(WebAssembly as unknown as { Module: unknown }).Module = refuse
    try {
      const fresh = await import('../../polyfills/zlib.js') as unknown as Zlib
      const stream = fresh.createZstdCompress({ params: { 101: 99 } })
      const error = await new Promise<Error & { code?: string }>((resolve) => {
        stream.on('error', resolve)
        stream.write(tiny)
      })
      expect(error.code).toBe('ERR_ZLIB_INITIALIZATION_FAILED')
      expect(error.message).toBe('Setting parameter failed')
    } finally {
      ;(WebAssembly as unknown as { Module: unknown }).Module = RealModule
    }
  })
})

describe('a host that refuses WebAssembly altogether', () => {
  const real = { Module: WebAssembly.Module, compile: WebAssembly.compile, instantiate: WebAssembly.instantiate }
  const refusal = (): Error => new WebAssembly.CompileError('WebAssembly.compile(): Refused to compile or instantiate WebAssembly module because \'wasm-unsafe-eval\' is not an allowed source')
  const refuse = (): void => {
    const target = WebAssembly as unknown as Record<string, unknown>
    target.Module = function () { throw refusal() }
    target.compile = async () => { throw refusal() }
    target.instantiate = async () => { throw refusal() }
  }
  const allow = (): void => { Object.assign(WebAssembly, real) }
  /** What a callback form answers, or `never` when it is not called within a second: a hang is a failure, not a timeout. */
  const answer = async (start: (done: (error: (Error & { code?: string }) | null, result?: Buffer) => void) => void): Promise<{ error: (Error & { code?: string }) | null, result?: Buffer | undefined } | 'never'> => {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('never'), 1000)
      start((error, result) => { clearTimeout(timer); resolve({ error, result }) })
    })
  }

  it('reports the failure through the callback of every call, forgets the failed load, and a later call works', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    vi.resetModules()
    refuse()
    try {
      const fresh = await import('../../polyfills/zlib.js') as unknown as Zlib
      const first = await answer((done) => { fresh.zstdCompress(tiny, done) })
      expect(first).not.toBe('never')
      expect((first as { error: Error & { code?: string } }).error.code).toBe('ERR_ZLIB_INITIALIZATION_FAILED')
      // The rejected load is not kept: the second call asks the host again, and is answered, not parked behind the first failure.
      const second = await answer((done) => { fresh.zstdDecompress(node.zstdCompressSync(tiny), done) })
      expect(second).not.toBe('never')
      expect((second as { error: Error & { code?: string } }).error.code).toBe('ERR_ZLIB_INITIALIZATION_FAILED')

      allow()
      const third = await answer((done) => { fresh.zstdCompress(tiny, done) })
      expect(third).not.toBe('never')
      expect((third as { error: Error | null }).error).toBeNull()
      expect(node.zstdDecompressSync((third as { result: Buffer }).result).equals(tiny)).toBe(true)
    } finally {
      allow()
      await new Promise((resolve) => setTimeout(resolve, 20))
      process.off('unhandledRejection', onUnhandled)
    }
    expect(unhandled).toEqual([])
  })

  it('reports it through the error event of a stream, which is destroyed', async () => {
    vi.resetModules()
    refuse()
    try {
      const fresh = await import('../../polyfills/zlib.js') as unknown as Zlib
      const stream = fresh.createZstdCompress()
      const error = await new Promise<Error & { code?: string }>((resolve) => {
        stream.on('error', resolve)
        stream.write(tiny)
      })
      expect(error.code).toBe('ERR_ZLIB_INITIALIZATION_FAILED')
      expect(stream.destroyed).toBe(true)
    } finally {
      allow()
    }
  })
})

describe('an allocation the engine cannot satisfy', () => {
  /** Makes the engine refuse any request over `limit` bytes and records every address the stream gives back, so a second free of one is seen and never reaches the allocator. */
  async function refusingAbove (limit: number): Promise<{ doubleFreed: number[], restore: () => void }> {
    const engine = await loadZstdEngine()
    const realAlloc = engine.alloc.bind(engine)
    const realFree = engine.free.bind(engine)
    const live = new Set<number>()
    const doubleFreed: number[] = []
    engine.alloc = (size) => {
      if (size > limit) throw new RangeError(`Array buffer allocation failed: no room for ${String(size)} bytes`)
      const pointer = realAlloc(size)
      live.add(pointer)
      return pointer
    }
    engine.free = (pointer) => {
      if (pointer === 0) return
      if (!live.delete(pointer)) { doubleFreed.push(pointer); return }
      realFree(pointer)
    }
    return { doubleFreed, restore: () => { engine.alloc = realAlloc; engine.free = realFree } }
  }

  it('leaves no address behind for close() to free a second time', async () => {
    const refusing = await refusingAbove(1_000_000)
    try {
      const stream = mine.createZstdCompress() as unknown as { _handle: { writeSync: (...args: unknown[]) => void }, close: () => void }
      const out = new Uint8Array(16384)
      stream._handle.writeSync(0, new Uint8Array(100_000).fill(1), 0, 100_000, out, 0, 16384)
      // The second write is larger than the copy the stream holds: the old copy is given back, and the new one is refused.
      expect(() => stream._handle.writeSync(0, new Uint8Array(2_000_000).fill(2), 0, 2_000_000, out, 0, 16384)).toThrow(RangeError)
      stream.close()
      expect(refusing.doubleFreed).toEqual([])
    } finally {
      refusing.restore()
    }
  })

  it('reaches the callback of an asynchronous call, and nothing escapes a later turn of the loop', async () => {
    const refusing = await refusingAbove(1_000_000)
    try {
      const answer = await new Promise<(Error & { code?: string }) | null | 'never'>((resolve) => {
        const timer = setTimeout(() => resolve('never'), 1000)
        mine.zstdCompress(Buffer.alloc(2_000_000, 7), (error) => { clearTimeout(timer); resolve(error) })
      })
      expect(answer).not.toBe('never')
      expect((answer as Error & { code?: string }).code).toBe('ERR_MEMORY_ALLOCATION_FAILED')
      expect(refusing.doubleFreed).toEqual([])
    } finally {
      refusing.restore()
    }
  })
})

describe('memory and size', () => {
  it('gives back what a stream held: a hundred streams leave the engine no larger than a few', async () => {
    const engine = await loadZstdEngine()
    const input = sample(200_000, 8)
    for (let i = 0; i < 5; i++) mine.zstdDecompressSync(mine.zstdCompressSync(input, { params: { 100: 9 } }))
    const settled = engine.exports.memory.buffer.byteLength
    for (let i = 0; i < 100; i++) mine.zstdDecompressSync(mine.zstdCompressSync(input, { params: { 100: 9 } }))
    expect(engine.exports.memory.buffer.byteLength).toBe(settled)
  })

  it('compresses and decompresses a 24 MB input in many output blocks, and equals Node byte for byte', () => {
    const input = Buffer.from(sample(24_000_000, 13))
    const made = Buffer.from(mine.zstdCompressSync(input))
    expect(made.equals(node.zstdCompressSync(input))).toBe(true)
    expect(Buffer.from(mine.zstdDecompressSync(made)).equals(input)).toBe(true)
  }, 120_000)

  it('takes a chunkSize of 64 on a large input, which needs thousands of output blocks', () => {
    const input = Buffer.from(sample(3_000_000, 17))
    const made = Buffer.from(mine.zstdCompressSync(input, { chunkSize: 64 }))
    expect(made.equals(node.zstdCompressSync(input))).toBe(true)
  }, 120_000)

  it('stops at maxOutputLength with Node\'s error, and leaves no context behind', async () => {
    const engine = await loadZstdEngine()
    const input = Buffer.from(sample(500_000, 19))
    const framed = node.zstdCompressSync(input)
    for (let i = 0; i < 50; i++) {
      expect(outcome(() => mine.zstdDecompressSync(framed, { maxOutputLength: 1000 }))).toEqual(outcome(() => node.zstdDecompressSync(framed, { maxOutputLength: 1000 })))
    }
    const settled = engine.exports.memory.buffer.byteLength
    for (let i = 0; i < 50; i++) outcome(() => mine.zstdDecompressSync(framed, { maxOutputLength: 1000 }))
    expect(engine.exports.memory.buffer.byteLength).toBe(settled)
  })
})

describe('an engine that has grown full', () => {
  it('takes no new stream: one gets an instance of its own memory, and the full one still serves', async () => {
    const { loadZstdEngine: load, zstdEngineSync, FULL_ENGINE_BYTES } = await import('../engine.js')
    const first = await load()
    first.exports.memory.grow(FULL_ENGINE_BYTES / 65536)
    const next = zstdEngineSync('zlib.zstd')
    expect(next).not.toBe(first)
    expect(await load()).toBe(next)
    expect(first.version()).toBe(next.version())
    expect(Buffer.from(mine.zstdDecompressSync(mine.zstdCompressSync(tiny))).equals(tiny)).toBe(true)
  })
})
