// ZlibBase over a handle that only copies its input: the stream class's own behaviour (options, flush levels, the
// reprocess loop when output space runs out, the finish flush on the last chunk, errors, close and reset) measured
// against Node's own zlib streams, with no codec in the way.

import nodeZlib from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  createConvenienceMethod, createProperty, deprecateInstantiation, processCallback, ZlibBase, zlibBuffer, zlibBufferSync,
  type ZlibBaseOptions, type ZlibBaseStream, type ZlibDefaultFlush, type ZlibHandle
} from '../zlib-base.js'

const MODE = { DEFLATE: 1, BROTLI_ENCODE: 9, ZSTD_COMPRESS: 10 }
const ZLIB_DEFAULTS: ZlibDefaultFlush = { flush: 0, finishFlush: 4, fullFlush: 3 }
const BROTLI_DEFAULTS: ZlibDefaultFlush = { flush: 0, finishFlush: 2, fullFlush: 1 }
const ZSTD_DEFAULTS: ZlibDefaultFlush = { flush: 0, finishFlush: 2, fullFlush: 1 }
const FINISH = { zlib: 4, brotli: 2, zstd: 2 }

/** A codec that copies its input and, at the finish flush, appends one `!` once. */
class CopyHandle implements ZlibHandle {
  buffer: Uint8Array | null = null
  cb: ZlibHandle['cb']
  availOutBefore = 0
  availInBefore = 0
  inOff = 0
  flushFlag = 0
  closed = false
  resets = 0
  failWith: [string, number, string] | undefined
  trailerDone = false
  readonly flags: number[] = []
  readonly writeState = new Uint32Array(2)
  onerror: ZlibHandle['onerror']

  constructor (readonly finishFlag: number) {}

  writeSync (flushFlag: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): void {
    this.flags.push(flushFlag)
    if (this.failWith !== undefined) {
      this.onerror?.call(this, ...this.failWith)
      return
    }
    // The input is bytes, whatever view it came as: a codec reads `byteLength` bytes from `byteOffset`.
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    const copied = Math.min(inLen, outLen)
    out.set(bytes.subarray(inOff, inOff + copied), outOff)
    let availOut = outLen - copied
    const availIn = inLen - copied
    if (availIn === 0 && flushFlag === this.finishFlag && !this.trailerDone && availOut > 0) {
      out[outOff + copied] = 0x21
      availOut -= 1
      this.trailerDone = true
    }
    this.writeState[0] = availOut
    this.writeState[1] = availIn
  }

  write (flushFlag: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): void {
    this.writeSync(flushFlag, input, inOff, inLen, out, outOff, outLen)
    const failed = this.failWith !== undefined
    setImmediate(() => { if (!failed) processCallback.call(this) })
  }

  reset (): void { this.resets += 1; this.trailerDone = false }
  close (): void { this.closed = true }
}

type CopyStream = ZlibBaseStream & { handleForTest: CopyHandle }

/** A stream class built the way Node builds `Brotli`: a function constructor applying `ZlibBase`. */
function makeCopyStream (opts: ZlibBaseOptions | undefined, mode = MODE.DEFLATE, defaults = ZLIB_DEFAULTS, finishFlag = FINISH.zlib): CopyStream {
  const handle = new CopyHandle(finishFlag)
  const stream = Object.create(CopyFunction.prototype) as CopyStream
  stream.handleForTest = handle
  stream._writeState = handle.writeState
  Reflect.apply(ZlibBase, stream, [opts, mode, handle, defaults])
  return stream
}
function CopyFunction (): void {}
Object.setPrototypeOf(CopyFunction.prototype, ZlibBase.prototype)

class ClassCopyStream extends ZlibBase {
  readonly handleForTest: CopyHandle
  constructor (opts?: ZlibBaseOptions) {
    const handle = new CopyHandle(FINISH.zlib)
    super(opts, MODE.DEFLATE, handle, ZLIB_DEFAULTS)
    this.handleForTest = handle
    this._writeState = handle.writeState
  }
}

function collect (stream: ZlibBaseStream): Promise<{ data: Uint8Array[], events: string[] }> {
  const data: Uint8Array[] = []
  const events: string[] = []
  return new Promise((resolve, reject) => {
    stream.on('data', (chunk: Uint8Array) => { data.push(chunk) })
    stream.on('finish', () => events.push('finish'))
    stream.on('end', () => events.push('end'))
    stream.on('close', () => { events.push('close'); resolve({ data, events }) })
    stream.on('error', reject)
  })
}

const text = (chunks: Uint8Array[]): string => Buffer.concat(chunks).toString()

describe('ZlibBase as a stream', () => {
  it('writes through the handle and finishes with the finish flush on the last chunk', async () => {
    const stream = makeCopyStream(undefined)
    const done = collect(stream)
    stream.write('abc')
    stream.write('def')
    stream.end()
    const { data, events } = await done
    expect(text(data)).toBe('abcdef!')
    expect(events).toEqual(['finish', 'end', 'close'])
    expect(stream.bytesWritten).toBe(6)
    expect(stream._handle).toBeNull()
    expect(stream._closed).toBe(true)
    expect(stream.handleForTest.closed).toBe(true)
  })

  it('reprocesses a chunk while the output buffer is full', async () => {
    const stream = makeCopyStream({ chunkSize: 64 })
    const done = collect(stream)
    const input = Buffer.alloc(1000, 'x')
    stream.end(input)
    const { data } = await done
    expect(text(data)).toBe(`${'x'.repeat(1000)}!`)
    expect(data.length).toBeGreaterThan(10)
    expect(data.every((chunk) => chunk.length <= 64)).toBe(true)
    expect(stream.bytesWritten).toBe(1000)
  })

  it('works as a base class of an ES class, and a stream made with Reflect.apply is an instance of it too', async () => {
    const stream = new ClassCopyStream()
    const done = collect(stream)
    stream.end('hello')
    expect(text((await done).data)).toBe('hello!')
    const applied = makeCopyStream(undefined)
    expect(applied instanceof ZlibBase).toBe(true)
    applied.close()
  })

  it('flush() puts what was written so far into the output and calls back, before the stream ends', async () => {
    const stream = makeCopyStream(undefined)
    const chunks: Uint8Array[] = []
    stream.on('data', (chunk: Uint8Array) => chunks.push(chunk))
    stream.write('part one')
    await new Promise<void>((resolve) => stream.flush(() => resolve()))
    expect(text(chunks)).toBe('part one')
    await new Promise<void>((resolve) => stream.flush(2, () => resolve()))
    stream.end()
    await new Promise<void>((resolve) => stream.on('end', resolve))
    expect(text(chunks)).toBe('part one!')
  })

  it('flush(level) reaches the handle as that flush level, and flush() as the default full flush, through the stream the page has', async () => {
    const stream = makeCopyStream(undefined)
    stream.on('data', () => undefined)
    stream.write('a')
    for (const level of [undefined, 2, 1, 5, 0]) {
      await new Promise<void>((resolve) => { if (level === undefined) stream.flush(() => resolve()); else stream.flush(level, () => resolve()) })
    }
    stream.end()
    await new Promise<void>((resolve) => stream.on('close', resolve))
    expect(stream.handleForTest.flags).toEqual([0, 3, 2, 1, 5, 0, 4])
  })

  it('flush() on a stream that has ended waits for end, and on one that finished calls back at once', async () => {
    const stream = makeCopyStream(undefined)
    const done = collect(stream)
    stream.end('x')
    const order: string[] = []
    stream.flush(() => order.push('flush'))
    await done
    expect(order).toEqual(['flush'])
    await new Promise<void>((resolve) => stream.flush(() => { order.push('late'); resolve() }))
    expect(order).toEqual(['flush', 'late'])
  })

  it('close(cb) destroys the stream, calls back and nulls the handle; reset after close is an internal assertion as in Node', async () => {
    const stream = makeCopyStream(undefined)
    await new Promise<void>((resolve) => stream.close(() => resolve()))
    expect(stream._handle).toBeNull()
    expect(stream.destroyed).toBe(true)
    let ours: Error | undefined
    try { stream.reset() } catch (error) { ours = error as Error }
    const node = nodeZlib.createDeflate()
    node.close()
    let theirs: Error | undefined
    try { node.reset() } catch (error) { theirs = error as Error }
    expect(ours?.message).toBe(theirs?.message)
    expect((ours as Error & { code: string }).code).toBe('ERR_INTERNAL_ASSERTION')
  })

  it('reset() asks the handle to reset', () => {
    const stream = makeCopyStream(undefined)
    expect(stream.reset()).toBeUndefined()
    expect(stream.handleForTest.resets).toBe(1)
    stream.close()
  })

  it('a failure the handle reports destroys the stream with errno and code, as Node shapes it', async () => {
    const stream = makeCopyStream(undefined)
    stream.handleForTest.failWith = ['Decompression failed', -14, 'ERR__ERROR_FORMAT_PADDING_1']
    const failed = new Promise<Error>((resolve) => stream.on('error', resolve))
    const closed = new Promise<void>((resolve) => stream.on('close', resolve))
    stream.write('x')
    const error = await failed as Error & { errno: number, code: string }
    await closed
    expect(error.message).toBe('Decompression failed')
    expect(error.errno).toBe(-14)
    expect(error.code).toBe('ERR__ERROR_FORMAT_PADDING_1')
    expect(Object.keys(error)).toEqual(['errno', 'code'])
    expect(stream._handle).toBeNull()
  })

  it('rejectGarbageAfterEnd turns input left over after the end into ERR_TRAILING_JUNK_AFTER_STREAM_END', async () => {
    const stream = makeCopyStream({ rejectGarbageAfterEnd: true, chunkSize: 64 })
    stream.handleForTest.writeState[0] = 0
    // A handle that leaves input unread while output space remains.
    stream.handleForTest.writeSync = function (this: CopyHandle, _flush, _in, _inOff, inLen, _out, _outOff, outLen) {
      this.writeState[0] = outLen
      this.writeState[1] = inLen
    }
    const failed = new Promise<Error>((resolve) => stream.on('error', resolve))
    stream.write('junk')
    const error = await failed as Error & { code: string }
    expect(error.code).toBe('ERR_TRAILING_JUNK_AFTER_STREAM_END')
    expect(error.message).toBe('Trailing junk found after the end of the compressed stream')
  })

  it('without rejectGarbageAfterEnd, input left over after the end ends the readable side quietly', async () => {
    const stream = makeCopyStream(undefined)
    stream.handleForTest.writeSync = function (this: CopyHandle, _flush, _in, _inOff, inLen, _out, _outOff, outLen) {
      this.writeState[0] = outLen
      this.writeState[1] = inLen
    }
    const done = collect(stream)
    stream.write('junk')
    stream.end()
    const { data, events } = await done
    expect(data).toEqual([])
    expect(events).toContain('end')
  })
})

describe('ZlibBase one-shot helpers', () => {
  const sync = createConvenienceMethod(function (opts?: unknown) { return makeCopyStream(opts as ZlibBaseOptions) } as never, true)
  const async = createConvenienceMethod(function (opts?: unknown) { return makeCopyStream(opts as ZlibBaseOptions) } as never, false)

  it('the sync form takes a string, any view and an ArrayBuffer, and closes the stream', () => {
    expect(String(sync('abc'))).toBe('abc!')
    expect(String(sync(Buffer.from('abc')))).toBe('abc!')
    expect(String(sync(new Uint16Array([0x6261, 0x63])))).toBe('abc\0!')
    expect(String(sync(new DataView(new TextEncoder().encode('xyz').buffer)))).toBe('xyz!')
    expect(String(sync(new TextEncoder().encode('abc').buffer))).toBe('abc!')
    expect(String(sync(new SharedArrayBuffer(2)))).toBe('\0\0!')
    expect(String(sync(''))).toBe('!')
  })

  it('the sync form refuses other input with the message Node gives', () => {
    for (const value of [undefined, null, 5, {}, [], true]) {
      let ours: Error | undefined
      try { sync(value) } catch (error) { ours = error as Error }
      let theirs: Error | undefined
      try { nodeZlib.deflateSync(value as never) } catch (error) { theirs = error as Error }
      expect(ours?.message).toBe(theirs?.message)
      expect((ours as Error & { code: string }).code).toBe('ERR_INVALID_ARG_TYPE')
    }
  })

  it('the callback form answers the bytes, the options may be left out, and info returns the engine', async () => {
    const plain = await new Promise<unknown>((resolve) => async('abc', (_error: unknown, result: unknown) => resolve(result)))
    expect(String(plain)).toBe('abc!')
    const withOptions = await new Promise<unknown>((resolve) => async('abc', { chunkSize: 100 }, (_error: unknown, result: unknown) => resolve(result)))
    expect(String(withOptions)).toBe('abc!')
    const info = await new Promise<{ buffer: Uint8Array, engine: ZlibBaseStream }>((resolve) => async('abc', { info: true }, (_error: unknown, result: never) => resolve(result)))
    expect(Object.keys(info)).toEqual(['buffer', 'engine'])
    expect(String(info.buffer)).toBe('abc!')
    expect(info.engine._handle).toBeNull()
  })

  it('the callback form refuses input that is no bytes with the message Node gives', () => {
    for (const value of [5, {}, [], true]) {
      let ours: Error | undefined
      try { zlibBuffer(makeCopyStream(undefined), value, () => undefined) } catch (error) { ours = error as Error }
      let theirs: Error | undefined
      try { (nodeZlib.deflate as (...args: unknown[]) => void)(value, () => undefined) } catch (error) { theirs = error as Error }
      expect(ours?.message).toBe(theirs?.message)
      expect((ours as Error & { code: string }).code).toBe('ERR_INVALID_ARG_TYPE')
    }
  })

  it('the callback form refuses a missing callback as Node does', () => {
    let ours: Error | undefined
    try { zlibBuffer(makeCopyStream(undefined), 'a', undefined) } catch (error) { ours = error as Error }
    let theirs: Error | undefined
    try { (nodeZlib.deflate as (...args: unknown[]) => void)('a', undefined) } catch (error) { theirs = error as Error }
    expect(ours?.message).toBe(theirs?.message)
  })

  it('maxOutputLength is ERR_BUFFER_TOO_LARGE in both forms', async () => {
    let ours: Error | undefined
    try { sync('abcdef', { maxOutputLength: 5 }) } catch (error) { ours = error as Error }
    let theirs: Error | undefined
    try { nodeZlib.deflateSync(Buffer.alloc(100000, 'ab'), { maxOutputLength: 5 }) } catch (error) { theirs = error as Error }
    expect(ours).toBeInstanceOf(RangeError)
    expect((ours as Error & { code: string }).code).toBe('ERR_BUFFER_TOO_LARGE')
    expect(ours?.message).toBe(theirs?.message)
    const result = await new Promise<Error>((resolve) => async('abcdef', { maxOutputLength: 5 }, (error: Error) => resolve(error)))
    expect(result.message).toBe('Cannot create a Buffer larger than 5 bytes')
  })

  it('a failure of the handle is thrown by the sync form', () => {
    const failing = createConvenienceMethod(function () {
      const stream = makeCopyStream(undefined)
      stream.handleForTest.failWith = ['unexpected end of file', -5, 'Z_BUF_ERROR']
      return stream
    } as never, true)
    let thrown: (Error & { errno?: number, code?: string }) | undefined
    try { failing('abc') } catch (error) { thrown = error as Error }
    expect(thrown?.message).toBe('unexpected end of file')
    expect(thrown?.errno).toBe(-5)
    expect(thrown?.code).toBe('Z_BUF_ERROR')
  })

  it('createProperty is a read-only enumerable function named value that makes a stream', () => {
    const descriptor = createProperty(function (opts?: unknown) { return makeCopyStream(opts as ZlibBaseOptions) } as never)
    expect(descriptor.writable).toBeUndefined()
    expect(descriptor.enumerable).toBe(true)
    expect(descriptor.configurable).toBe(true)
    const make = descriptor.value as (options?: unknown) => ZlibBaseStream
    expect(make.name).toBe('value')
    expect(make.length).toBe(1)
    const stream = make()
    expect(stream._handle).not.toBeNull()
    stream.close()
  })
})

describe('ZlibBase options, compared with Node', () => {
  const FAMILIES = [
    { name: 'zlib', mode: MODE.DEFLATE, defaults: ZLIB_DEFAULTS, finish: FINISH.zlib, node: (options: object) => new nodeZlib.Deflate(options) },
    { name: 'brotli', mode: MODE.BROTLI_ENCODE, defaults: BROTLI_DEFAULTS, finish: FINISH.brotli, node: (options: object) => new nodeZlib.BrotliCompress(options) },
    { name: 'zstd', mode: MODE.ZSTD_COMPRESS, defaults: ZSTD_DEFAULTS, finish: FINISH.zstd, node: (options: object) => new nodeZlib.ZstdCompress(options) }
  ]
  const VALUES: unknown[] = [
    undefined, null, 0, 1, 2, 3, 4, 5, 6, -1, 63, 64, 70000, 1.5, NaN, Infinity, -Infinity, '1', true, {}, 1e21, 2 ** 32 + 1,
    Number.MAX_SAFE_INTEGER, 2 ** 53
  ]
  const KEYS = ['chunkSize', 'flush', 'finishFlush', 'maxOutputLength']

  function outcome (build: () => { close: () => void, _chunkSize?: number, _defaultFlushFlag?: number, _finishFlushFlag?: number, _maxOutputLength?: number }): string {
    try {
      const stream = build()
      const summary = JSON.stringify([stream._chunkSize, stream._defaultFlushFlag, stream._finishFlushFlag, stream._maxOutputLength])
      stream.close()
      return summary
    } catch (error) {
      const { name, code, message } = error as Error & { code: string }
      return `${name} ${code} ${message}`
    }
  }

  for (const family of FAMILIES) {
    it(`${family.name}: every value of chunkSize, flush, finishFlush and maxOutputLength is accepted or refused as Node does`, () => {
      for (const key of KEYS) {
        for (const value of VALUES) {
          // Node would try to allocate a chunk of that size.
          if (key === 'chunkSize' && typeof value === 'number' && value > 2 ** 24 && value <= Number.MAX_SAFE_INTEGER) continue
          const options = { [key]: value }
          const theirs = outcome(() => family.node(options) as never)
          const ours = outcome(() => makeCopyStream(options, family.mode, family.defaults, family.finish) as never)
          expect(ours, `${key}: ${String(value)}`).toBe(theirs)
        }
      }
    })
  }

  it('a chunkSize no allocation can give is refused with the engine\'s own RangeError, as Node refuses it', () => {
    for (const family of FAMILIES) {
      // Past any address space: a host that hands out memory lazily (macOS) gives 2 ** 40 bytes, and Node accepts it.
      for (const chunkSize of [2 ** 50, 2 ** 52]) {
        const options = { chunkSize }
        const theirs = outcome(() => family.node(options) as never)
        const ours = outcome(() => makeCopyStream(options, family.mode, family.defaults, family.finish) as never)
        expect(theirs).toContain('RangeError')
        expect(ours, `${family.name}: ${String(chunkSize)}`).toBe(theirs)
      }
    }
  })

  it('a non-byte stream mode is made a byte stream, whatever the options say', () => {
    for (const options of [{ encoding: 'utf8' }, { objectMode: true }, { writableObjectMode: true }]) {
      const stream = makeCopyStream(options) as unknown as { _readableState: { objectMode: boolean, encoding: unknown }, _writableState: { objectMode: boolean } }
      expect(stream._readableState.objectMode).toBe(false)
      expect(stream._writableState.objectMode).toBe(false)
      expect(stream._readableState.encoding ?? null).toBeNull()
      ;(stream as unknown as ZlibBaseStream).close()
    }
  })

  it('refuses a mode that is not a codec of the module with an internal assertion', () => {
    expect(() => makeCopyStream(undefined, 99)).toThrow(/ERR_INTERNAL_ASSERTION|mode >= DEFLATE/)
    expect(() => makeCopyStream(undefined, 'x' as unknown as number)).toThrow()
  })
})

describe('deprecateInstantiation', () => {
  it('warns once per code with Node\'s wording, then makes the object', async () => {
    const warnings: Array<{ name: string, code: string, message: string }> = []
    const listener = (warning: Error & { code: string }): void => { warnings.push({ name: warning.name, code: warning.code, message: warning.message }) }
    process.on('warning', listener)
    class Thing { constructor (readonly options?: unknown) {} }
    const first = deprecateInstantiation(Thing as never, 'DEP9999', { a: 1 }) as Thing
    const second = deprecateInstantiation(Thing as never, 'DEP9999') as Thing
    await new Promise((resolve) => setImmediate(resolve))
    process.off('warning', listener)
    expect(first).toBeInstanceOf(Thing)
    expect(first.options).toEqual({ a: 1 })
    expect(second).toBeInstanceOf(Thing)
    expect(warnings).toEqual([{ name: 'DeprecationWarning', code: 'DEP9999', message: "Instantiating Thing without the 'new' keyword has been deprecated." }])
  })
})

describe('zlibBufferSync', () => {
  it('is the function the sync convenience methods call', () => {
    expect(String(zlibBufferSync(makeCopyStream(undefined), 'abc'))).toBe('abc!')
  })
})
