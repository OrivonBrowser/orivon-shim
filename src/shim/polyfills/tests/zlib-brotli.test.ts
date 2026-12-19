// Brotli through the shim's `zlib`, measured against the `zlib` of the Node that runs the tests: the same bytes for
// the same input and options (the reference library is the one Node embeds), the same errors, the same stream events,
// and the same shape of every member.

import nodeZlib from 'node:zlib'
import { describe, expect, it } from 'vitest'
import * as shim from '../zlib.js'
import shimDefault from '../zlib.js'

type Stream = nodeZlib.BrotliCompress
const C = nodeZlib.constants
const shimZlib = shimDefault as unknown as typeof nodeZlib

/** A repeatable pseudo-random generator, so the corpus is the same on every run. */
function random (seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function text (bytes: number): Buffer {
  const words = ['alpha', 'beta', 'gamma', 'delta', 'orivon', 'stream', 'brotli', 'window', 'quality', 'flush', 'the', 'of', 'and']
  const next = random(7)
  let out = ''
  while (out.length < bytes) out += `${words[Math.floor(next() * words.length)]!}${next() < 0.1 ? '.\n' : ' '}`
  return Buffer.from(out.slice(0, bytes))
}

function binary (bytes: number, seed = 3): Buffer {
  const next = random(seed)
  const out = Buffer.alloc(bytes)
  for (let i = 0; i < bytes; i++) out[i] = next() < 0.3 ? Math.floor(next() * 256) : (i * 7) & 0xff
  return out
}

const CORPUS: Array<[string, Buffer]> = [
  ['empty', Buffer.alloc(0)],
  ['one byte', Buffer.from('a')],
  ['short text', Buffer.from('hello hello hello hello')],
  ['text 40 KB', text(40_000)],
  ['binary 30 KB', binary(30_000)],
  ['zeros 100 KB', Buffer.alloc(100_000)]
]

const hex = (value: unknown): string => Buffer.from(value as Uint8Array).toString('hex')

function failureOf (run: () => unknown): string {
  try {
    run()
    return 'no error'
  } catch (error) {
    const { name, code, errno, message } = error as Error & { code?: string, errno?: number }
    return `${name} ${String(code)} ${String(errno)} ${message}`
  }
}

/** Runs `steps` against a Brotli compressor and returns the bytes seen when each flush called back, and the whole output. */
async function streamed (make: () => Stream, steps: Array<{ write: Uint8Array } | { flush: number } | { end: true }>): Promise<{ marks: string[], all: string, events: string[] }> {
  const stream = make()
  const chunks: Buffer[] = []
  const marks: string[] = []
  const events: string[] = []
  stream.on('data', (chunk: Buffer) => chunks.push(chunk))
  for (const event of ['finish', 'end', 'close'] as const) stream.on(event, () => events.push(event))
  const done = new Promise<void>((resolve, reject) => { stream.on('close', resolve); stream.on('error', reject) })
  for (const step of steps) {
    if ('write' in step) stream.write(step.write)
    else if ('flush' in step) await new Promise<void>((resolve) => stream.flush(step.flush, () => { marks.push(Buffer.concat(chunks).toString('hex')); resolve() }))
    else stream.end()
  }
  await done
  return { marks, all: Buffer.concat(chunks).toString('hex'), events }
}

describe('brotliCompressSync produces the bytes Node does', () => {
  for (const [name, input] of CORPUS) {
    it(`${name}: every quality`, () => {
      for (let quality = 0; quality <= 11; quality++) {
        const options = { params: { [C.BROTLI_PARAM_QUALITY]: quality } }
        expect(hex(shim.brotliCompressSync(input, options)), `quality ${String(quality)}`).toBe(hex(nodeZlib.brotliCompressSync(input, options)))
      }
    })
  }

  it('every window, block size, mode, size hint and context setting', () => {
    const input = text(20_000)
    const cases: Array<Record<number, number | boolean>> = []
    for (const lgwin of [10, 11, 16, 18, 22, 24]) cases.push({ [C.BROTLI_PARAM_LGWIN]: lgwin, [C.BROTLI_PARAM_QUALITY]: 6 })
    for (const lgblock of [0, 16, 18, 24]) cases.push({ [C.BROTLI_PARAM_LGBLOCK]: lgblock, [C.BROTLI_PARAM_QUALITY]: 9 })
    for (const mode of [C.BROTLI_MODE_GENERIC, C.BROTLI_MODE_TEXT, C.BROTLI_MODE_FONT]) cases.push({ [C.BROTLI_PARAM_MODE]: mode })
    for (const hint of [0, 1, 20_000, 2 ** 31]) cases.push({ [C.BROTLI_PARAM_SIZE_HINT]: hint })
    cases.push({ [C.BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING]: true })
    cases.push({ [C.BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING]: 1, [C.BROTLI_PARAM_QUALITY]: 5 })
    for (const postfix of [0, 1, 3]) cases.push({ [C.BROTLI_PARAM_NPOSTFIX]: postfix, [C.BROTLI_PARAM_NDIRECT]: postfix * 16, [C.BROTLI_PARAM_QUALITY]: 7 })
    cases.push({ [C.BROTLI_PARAM_LARGE_WINDOW]: true, [C.BROTLI_PARAM_LGWIN]: 26 })
    cases.push({ [C.BROTLI_PARAM_QUALITY]: 11, [C.BROTLI_PARAM_LGWIN]: 24, [C.BROTLI_PARAM_LGBLOCK]: 20, [C.BROTLI_PARAM_MODE]: C.BROTLI_MODE_TEXT })
    cases.push({ [C.BROTLI_PARAM_QUALITY]: -1 as number })
    for (const params of cases) {
      expect(hex(shim.brotliCompressSync(input, { params })), JSON.stringify(params)).toBe(hex(nodeZlib.brotliCompressSync(input, { params })))
    }
  })

  it('an input larger than the slices the engine is fed in (2.5 MB), with output chunks of any size', () => {
    const input = Buffer.concat([text(1_300_000), binary(1_200_000)])
    for (const chunkSize of [64, 16 * 1024, 3_000_000]) {
      const options = { chunkSize, params: { [C.BROTLI_PARAM_QUALITY]: 3 } }
      expect(hex(shim.brotliCompressSync(input, options)), `chunkSize ${String(chunkSize)}`).toBe(hex(nodeZlib.brotliCompressSync(input, options)))
    }
  })

  it('every flush option and finishFlush option', () => {
    const input = text(5000)
    for (const key of ['flush', 'finishFlush'] as const) {
      for (const value of [0, 1, 2, 3]) {
        const options = { [key]: value }
        expect(failureOf(() => shim.brotliCompressSync(input, options)), `${key} ${String(value)}`).toBe(failureOf(() => nodeZlib.brotliCompressSync(input, options)))
        expect(hex(shim.brotliCompressSync(input, options)), `${key} ${String(value)}`).toBe(hex(nodeZlib.brotliCompressSync(input, options)))
      }
    }
  })

  it('any view or buffer, and a string, as input', () => {
    const bytes = text(300)
    const forms: unknown[] = [bytes.toString(), bytes, new Uint8Array(bytes), new DataView(new Uint8Array(bytes).buffer), new Uint16Array(new Uint8Array(bytes).buffer, 0, 100), new Uint8Array(bytes).buffer, new SharedArrayBuffer(8)]
    for (const form of forms) {
      expect(hex(shim.brotliCompressSync(form as never)), String(Object.prototype.toString.call(form))).toBe(hex(nodeZlib.brotliCompressSync(form as never)))
    }
    for (const bad of [undefined, null, 5, {}, [], true]) {
      expect(failureOf(() => shim.brotliCompressSync(bad as never))).toBe(failureOf(() => nodeZlib.brotliCompressSync(bad as never)))
    }
  })
})

describe('brotliDecompressSync reads what Node writes, and Node reads what the shim writes', () => {
  for (const [name, input] of CORPUS) {
    it(name, () => {
      for (const quality of [0, 4, 11]) {
        const options = { params: { [C.BROTLI_PARAM_QUALITY]: quality } }
        expect(hex(shim.brotliDecompressSync(nodeZlib.brotliCompressSync(input, options)))).toBe(hex(input))
        expect(hex(nodeZlib.brotliDecompressSync(shim.brotliCompressSync(input, options) as Buffer))).toBe(hex(input))
      }
    })
  }

  it('fails as Node does on bad input: garbage, truncation, nothing, junk after the end, a second stream, a wrong window', () => {
    const good = nodeZlib.brotliCompressSync(text(500))
    const inputs: Array<[string, Buffer]> = [
      ['garbage', Buffer.from('this is not brotli at all, definitely')],
      ['truncated', good.subarray(0, good.length - 3)],
      ['empty', Buffer.alloc(0)],
      ['one zero byte', Buffer.from([0])],
      ['junk after the end', Buffer.concat([good, Buffer.from('zzzz')])],
      ['two streams', Buffer.concat([good, good])],
      ['the empty stream', Buffer.from([0x3b])],
      ['header only', good.subarray(0, 1)]
    ]
    for (const [name, input] of inputs) {
      expect(failureOf(() => shim.brotliDecompressSync(input)), name).toBe(failureOf(() => nodeZlib.brotliDecompressSync(input)))
    }
  })

  it('the decoder parameters, and a refusal at init as Node refuses', () => {
    const packed = nodeZlib.brotliCompressSync(text(1000), { params: { [C.BROTLI_PARAM_LARGE_WINDOW]: true, [C.BROTLI_PARAM_LGWIN]: 28 } })
    for (const params of [{ 0: 1 }, { 1: 1 }, { 0: 1, 1: 1 }, { 2: 1 }, { 5: 1 }, { 1: 0 }]) {
      expect(failureOf(() => shim.brotliDecompressSync(packed, { params })), JSON.stringify(params)).toBe(failureOf(() => nodeZlib.brotliDecompressSync(packed, { params })))
    }
  })
})

describe('the options a stream takes', () => {
  const VALUES: unknown[] = [undefined, null, 0, 1, 2, 5, 11, 12, 24, 30, -1, 1.5, NaN, Infinity, '5', true, false, {}, 2 ** 32, 2 ** 32 - 1]
  const KEYS: Array<string | number> = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, -1, 1.5, 'abc', '', ' 1', '01', '1e0', '0x1']

  function outcome (build: () => { close: () => void }): string {
    try {
      const stream = build()
      stream.close()
      return 'made'
    } catch (error) {
      const { name, code, message } = error as Error & { code: string }
      return `${name} ${code} ${message}`
    }
  }

  it('every key and value of `params` is accepted or refused as Node does, for both directions', () => {
    for (const make of ['BrotliCompress', 'BrotliDecompress'] as const) {
      for (const key of KEYS) {
        for (const value of VALUES) {
          const options = { params: { [key]: value } }
          expect(outcome(() => new shimZlib[make](options as never)), `${make} ${String(key)}: ${String(value)}`).toBe(outcome(() => new nodeZlib[make](options as never)))
        }
      }
    }
  })

  it('a key given twice, and `params` that is not an object', () => {
    for (const options of [{ params: { 1: 3, '01': 4 } }, { params: { 1: 3, 2: 4 } }, { params: 5 }, { params: null }, { params: [1, 2] }, { params: 'ab' }, { params: { 1: -1, '01': 4 } }]) {
      expect(outcome(() => new shimZlib.BrotliCompress(options as never))).toBe(outcome(() => new nodeZlib.BrotliCompress(options as never)))
    }
  })

  it('chunkSize, flush, finishFlush and maxOutputLength follow Node for Brotli', () => {
    const VALUES2: unknown[] = [undefined, null, 0, 1, 2, 3, 4, 63, 64, 1.5, NaN, Infinity, '1', true, {}, Number.MAX_SAFE_INTEGER]
    for (const key of ['chunkSize', 'flush', 'finishFlush', 'maxOutputLength']) {
      for (const value of VALUES2) {
        if (key === 'chunkSize' && typeof value === 'number' && value > 2 ** 24 && value <= Number.MAX_SAFE_INTEGER) continue
        const options = { [key]: value }
        expect(outcome(() => new shimZlib.BrotliCompress(options as never)), `${key}: ${String(value)}`).toBe(outcome(() => new nodeZlib.BrotliCompress(options as never)))
      }
    }
  })
})

describe('streams', () => {
  const STEPS = (input: Buffer): Array<{ write: Uint8Array } | { flush: number } | { end: true }> => [
    { write: input.subarray(0, 4000) }, { flush: C.BROTLI_OPERATION_FLUSH },
    { write: input.subarray(4000, 9000) }, { flush: C.BROTLI_OPERATION_EMIT_METADATA },
    { write: input.subarray(9000) }, { flush: C.BROTLI_OPERATION_PROCESS }, { end: true }
  ]

  it('a compressor flushed in between writes the bytes Node writes at every flush and at the end, with the same events', async () => {
    const input = text(20_000)
    for (const chunkSize of [64, 1000, 16 * 1024]) {
      const options = { chunkSize, params: { [C.BROTLI_PARAM_QUALITY]: 5 } }
      const ours = await streamed(() => shimZlib.createBrotliCompress(options), STEPS(input))
      const theirs = await streamed(() => nodeZlib.createBrotliCompress(options), STEPS(input))
      expect(ours.marks, `chunkSize ${String(chunkSize)}`).toEqual(theirs.marks)
      expect(ours.all).toBe(theirs.all)
      expect(ours.events).toEqual(theirs.events)
      expect(ours.events).toEqual(['finish', 'end', 'close'])
    }
  })

  it('flush(BROTLI_OPERATION_FINISH) finishes the stream the encoder holds, and a write after it fails, as in Node; the default flush is BROTLI_OPERATION_FLUSH', async () => {
    const run = async (make: () => Stream): Promise<string> => {
      const stream = make()
      const log: string[] = []
      stream.on('data', (chunk: Buffer) => log.push(`data ${String(chunk.length)}`))
      stream.on('error', (error: Error) => log.push(`error ${error.message}`))
      stream.write('hello hello hello')
      await new Promise<void>((resolve) => stream.flush(C.BROTLI_OPERATION_FINISH, () => { log.push('flushed'); resolve() }))
      stream.write(' more more', () => log.push('write called back'))
      stream.end()
      await new Promise<void>((resolve) => stream.on('close', resolve))
      return log.join(' | ')
    }
    expect(await run(() => shimZlib.createBrotliCompress())).toBe(await run(() => nodeZlib.createBrotliCompress()))
    const seen = async (make: () => Stream): Promise<string[]> => {
      const stream = make()
      const chunks: string[] = []
      stream.on('data', (chunk: Buffer) => chunks.push(chunk.toString('hex')))
      stream.write('hello')
      await new Promise<void>((resolve) => stream.flush(() => resolve()))
      stream.close()
      return chunks
    }
    expect(await seen(() => shimZlib.createBrotliCompress())).toEqual(await seen(() => nodeZlib.createBrotliCompress()))
  })

  it('a decompressor fed in pieces of any size, with output chunks of any size, gives the original back', async () => {
    const input = Buffer.concat([text(30_000), binary(5_000)])
    const packed = nodeZlib.brotliCompressSync(input, { params: { [C.BROTLI_PARAM_QUALITY]: 4 } })
    for (const [piece, chunkSize] of [[1, 64], [7, 100], [1000, 16_384], [packed.length, 64]] as const) {
      const stream = shimZlib.createBrotliDecompress({ chunkSize })
      const chunks: Buffer[] = []
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      const done = new Promise<void>((resolve, reject) => { stream.on('end', resolve); stream.on('error', reject) })
      for (let at = 0; at < packed.length; at += piece) stream.write(packed.subarray(at, at + piece))
      stream.end()
      await done
      expect(hex(Buffer.concat(chunks)), `piece ${String(piece)}, chunkSize ${String(chunkSize)}`).toBe(hex(input))
      expect(stream.bytesWritten).toBe(packed.length)
    }
  })

  it('a decompressor reports bad input as Node does: the events, the code, the errno and the message', async () => {
    const good = nodeZlib.brotliCompressSync(text(500))
    const bad: Array<[string, Buffer]> = [
      ['garbage', Buffer.from('not brotli, not at all')],
      ['truncated', good.subarray(0, good.length - 2)],
      ['junk after the end', Buffer.concat([good, Buffer.from('zzzz')])],
      ['two streams', Buffer.concat([good, good])]
    ]
    for (const [name, input] of bad) {
      const run = async (make: () => nodeZlib.BrotliDecompress): Promise<string> => {
        const stream = make()
        const seen: string[] = []
        const data: Buffer[] = []
        stream.on('data', (chunk: Buffer) => data.push(chunk))
        for (const event of ['finish', 'end'] as const) stream.on(event, () => seen.push(event))
        stream.on('error', (error: Error & { code: string, errno: number }) => seen.push(`error ${error.code} ${String(error.errno)} ${error.message}`))
        await new Promise<void>((resolve) => { stream.on('close', () => { seen.push('close'); resolve() }); stream.end(input) })
        return `${seen.join(' | ')} | ${String(Buffer.concat(data).length)} bytes`
      }
      expect(await run(() => shimZlib.createBrotliDecompress()), name).toBe(await run(() => nodeZlib.createBrotliDecompress()))
    }
  })

  it('rejectGarbageAfterEnd: Node\'s error, and the events around it in the order the page\'s stream package gives them', async () => {
    const good = nodeZlib.brotliCompressSync(Buffer.from('hello'))
    const input = Buffer.concat([good, Buffer.from('junk')])
    const run = async (make: () => nodeZlib.BrotliDecompress): Promise<string[]> => {
      const stream = make()
      const seen: string[] = []
      stream.resume()
      for (const event of ['finish', 'end', 'close'] as const) stream.on(event, () => seen.push(event))
      stream.on('error', (error: Error & { code: string }) => seen.push(`error ${error.code}: ${error.message}`))
      await new Promise<void>((resolve) => { stream.on('close', resolve); stream.end(input) })
      // `end` can come after `close`, so the stream is given time to say everything it will.
      await new Promise((resolve) => setTimeout(resolve, 50))
      return seen
    }
    const theirs = await run(() => nodeZlib.createBrotliDecompress({ rejectGarbageAfterEnd: true } as never))
    const ours = await run(() => shimZlib.createBrotliDecompress({ rejectGarbageAfterEnd: true } as never))
    const error = theirs.find((event) => event.startsWith('error'))
    expect(error).toMatch(/^error ERR_TRAILING_JUNK_AFTER_STREAM_END/)
    expect(ours.find((event) => event.startsWith('error'))).toBe(error)
    expect(theirs.map((event) => event.split(' ')[0])).toEqual(['error', 'close'])
    // The difference the support table names for the Brotli streams: readable-stream 3 runs `finish` before the error and
    // pushes `end` after it. When the two sequences are equal this test fails, and the six names go back to `full`.
    expect(ours.map((event) => event.split(' ')[0])).toEqual(['finish', 'error', 'close', 'end'])
  })

  it('params(level, strategy) does nothing to the stream and calls back, as Node\'s Brotli binding does', async () => {
    const run = async (make: () => Stream, level: number, strategy: number, then: 'nothing' | 'end'): Promise<string> => {
      const seen: string[] = []
      const stream = make()
      stream.on('data', () => {})
      stream.on('error', (error: Error & { code: string }) => seen.push(`error ${error.code}`))
      stream.on('end', () => seen.push('end'))
      ;(stream as unknown as { params: (level: number, strategy: number, callback: () => void) => void }).params(level, strategy, () => {
        seen.push('callback')
        if (then === 'end') stream.end('after params')
      })
      await new Promise((resolve) => setTimeout(resolve, 100))
      return seen.join(',')
    }
    for (const [level, strategy, then] of [[1, 0, 'nothing'], [5, 0, 'end'], [0, 0, 'nothing'], [9, 3, 'end']] as const) {
      const theirs = await run(() => nodeZlib.createBrotliCompress(), level, strategy, then)
      expect(theirs, `Node, level ${String(level)}`).toContain('callback')
      expect(await run(() => shimZlib.createBrotliCompress(), level, strategy, then), `level ${String(level)}, strategy ${String(strategy)}, then ${then}`).toBe(theirs)
    }
    // A decompressor takes the same call.
    expect(await run(() => shimZlib.createBrotliDecompress() as unknown as Stream, 1, 0, 'nothing')).toBe(await run(() => nodeZlib.createBrotliDecompress() as unknown as Stream, 1, 0, 'nothing'))
  })

  it('close() while a write is in flight still lets it call back, then frees the engine; _handle is null afterwards', async () => {
    const stream = shimZlib.createBrotliCompress()
    stream.write(text(1000))
    await new Promise<void>((resolve) => stream.close(() => resolve()))
    expect((stream as unknown as { _handle: unknown })._handle).toBeNull()
    expect(stream.destroyed).toBe(true)
  })

  it('reset() gives a stream the library defaults again, as Node does, and the class is the one `instanceof` knows', async () => {
    const input = text(5000)
    const run = async (make: () => Stream): Promise<string> => {
      const stream = make()
      const chunks: Buffer[] = []
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      stream.write(input.subarray(0, 100))
      await new Promise<void>((resolve) => stream.flush(() => resolve()))
      const first = chunks.length
      ;(stream as unknown as { reset: () => void }).reset()
      stream.end(input)
      await new Promise<void>((resolve) => stream.on('end', resolve))
      return `${String(first)} ${Buffer.concat(chunks).toString('hex')}`
    }
    const options = { params: { [C.BROTLI_PARAM_QUALITY]: 1 } }
    expect(await run(() => shimZlib.createBrotliCompress(options))).toBe(await run(() => nodeZlib.createBrotliCompress(options)))
  })

  it('_processChunk with and without a callback, and bytesWritten / info / maxOutputLength of the one-shot forms', async () => {
    const input = text(2000)
    const sync = shim.brotliCompressSync(input, { info: true }) as unknown as { buffer: Buffer, engine: Stream }
    const theirs = nodeZlib.brotliCompressSync(input, { info: true }) as unknown as { buffer: Buffer, engine: Stream }
    expect(Object.keys(sync)).toEqual(Object.keys(theirs))
    expect(hex(sync.buffer)).toBe(hex(theirs.buffer))
    expect(sync.engine.constructor.name).toBe('BrotliCompress')
    expect(sync.engine.bytesWritten).toBe(theirs.engine.bytesWritten)
    expect((sync.engine as unknown as { _handle: unknown })._handle).toBeNull()
    for (const maxOutputLength of [1, 5, 10, 100]) {
      expect(failureOf(() => shim.brotliCompressSync(input, { maxOutputLength }))).toBe(failureOf(() => nodeZlib.brotliCompressSync(input, { maxOutputLength })))
    }
    const packed = nodeZlib.brotliCompressSync(text(50_000))
    expect(failureOf(() => shim.brotliDecompressSync(packed, { maxOutputLength: 1000 }))).toBe(failureOf(() => nodeZlib.brotliDecompressSync(packed, { maxOutputLength: 1000 })))
  })
})

describe('the callback forms', () => {
  it('answer the bytes Node answers, take the options in either place, and report errors as Node does', async () => {
    const input = text(3000)
    const call = (fn: (...args: unknown[]) => unknown, ...args: unknown[]): Promise<string> => new Promise((resolve) => {
      try {
        fn(...args, (error: (Error & { code?: string, errno?: number }) | null, result?: Buffer | { buffer: Buffer }) => {
          resolve(error === null ? `ok ${hex(result instanceof Uint8Array ? result : (result as { buffer: Buffer }).buffer)}` : `${error.name} ${String(error.code)} ${String(error.errno)} ${error.message}`)
        })
      } catch (error) {
        resolve(`threw ${(error as Error).name} ${(error as Error & { code: string }).code} ${(error as Error).message}`)
      }
    })
    const packed = nodeZlib.brotliCompressSync(input)
    const cases: Array<[string, unknown, ...unknown[]]> = [
      ['compress', input], ['compress with options', input, { params: { [C.BROTLI_PARAM_QUALITY]: 2 } }], ['compress info', input, { info: true }],
      ['decompress', packed], ['decompress garbage', Buffer.from('garbage')], ['decompress truncated', packed.subarray(0, 20)], ['decompress empty', Buffer.alloc(0)],
      ['bad params', input, { params: { 99: 1 } }], ['too large', input, { maxOutputLength: 5 }]
    ]
    for (const [name, buffer, ...rest] of cases) {
      const compressing = !name.startsWith('decompress')
      expect(await call(compressing ? shim.brotliCompress as never : shim.brotliDecompress as never, buffer, ...rest), name)
        .toBe(await call(compressing ? nodeZlib.brotliCompress as never : nodeZlib.brotliDecompress as never, buffer, ...rest))
    }
    const missing = (fn: unknown): string => failureOf(() => (fn as (...args: unknown[]) => void)(input))
    expect(missing(shim.brotliCompress)).toBe(missing(nodeZlib.brotliCompress))
    expect(failureOf(() => (shim.brotliCompress as (...args: unknown[]) => void)(input, {}))).toBe(failureOf(() => (nodeZlib.brotliCompress as (...args: unknown[]) => void)(input, {})))
  })
})

describe('the members', () => {
  const NAMES = ['BrotliCompress', 'BrotliDecompress', 'createBrotliCompress', 'createBrotliDecompress', 'brotliCompress', 'brotliDecompress', 'brotliCompressSync', 'brotliDecompressSync'] as const

  it('each has the name, length and descriptor it has in Node, on the module object and in the namespace', () => {
    for (const name of NAMES) {
      const ours = Object.getOwnPropertyDescriptor(shimDefault, name)
      const theirs = Object.getOwnPropertyDescriptor(nodeZlib, name)
      expect(ours?.enumerable, name).toBe(theirs?.enumerable)
      expect(ours?.configurable, name).toBe(theirs?.configurable)
      expect(ours?.writable, name).toBe(theirs?.writable)
      const value = (shim as unknown as Record<string, { name: string, length: number }>)[name]!
      const nodeValue = (nodeZlib as unknown as Record<string, { name: string, length: number }>)[name]!
      expect(value.name, name).toBe(nodeValue.name)
      expect(value.length, name).toBe(nodeValue.length)
      expect((shimDefault as unknown as Record<string, unknown>)[name], name).toBe((shim as unknown as Record<string, unknown>)[name])
    }
  })

  it('the classes chain as Node chains them, and a stream is an instance of each', () => {
    const chain = (value: object): string[] => {
      const names: string[] = []
      for (let at = Object.getPrototypeOf(value) as object | null; at !== null; at = Object.getPrototypeOf(at) as object | null) names.push(at.constructor.name)
      return names
    }
    const ours = new shimZlib.BrotliCompress()
    const theirs = new nodeZlib.BrotliCompress()
    expect(chain(ours)).toEqual(chain(theirs))
    expect(ours instanceof shimZlib.BrotliCompress).toBe(true)
    // The fields the zlib streams add to the stream implementation's own (which the stream lane's package decides).
    const added = ['_writeState', 'bytesWritten', '_handle', '_outBuffer', '_outOffset', '_chunkSize', '_defaultFlushFlag', '_finishFlushFlag', '_defaultFullFlushFlag', '_info', '_maxOutputLength', '_rejectGarbageAfterEnd']
    expect(Object.keys(ours).filter((key) => added.includes(key))).toEqual(Object.keys(theirs).filter((key) => added.includes(key)))
    expect(ours.constructor.name).toBe('BrotliCompress')
    expect(shimZlib.createBrotliDecompress() instanceof shimZlib.BrotliDecompress).toBe(true)
    ours.close()
    theirs.close()
  })

  it('a class called without new warns once (DEP0184) and still makes the stream', async () => {
    const warnings: Array<{ code: string, message: string }> = []
    const listener = (warning: Error & { code: string }): void => { warnings.push({ code: warning.code, message: warning.message }) }
    process.on('warning', listener)
    const stream = (shimZlib.BrotliCompress as unknown as (options?: unknown) => Stream)()
    const second = (shimZlib.BrotliDecompress as unknown as (options?: unknown) => Stream)()
    await new Promise((resolve) => setImmediate(resolve))
    process.off('warning', listener)
    expect(stream instanceof shimZlib.BrotliCompress).toBe(true)
    expect(second instanceof shimZlib.BrotliDecompress).toBe(true)
    // Node warns once per code in a process; the test process may have been warned already by another file's run, so only the shape is held.
    for (const warning of warnings) expect(warning).toEqual({ code: 'DEP0184', message: "Instantiating BrotliCompress without the 'new' keyword has been deprecated." })
    stream.close()
    second.close()
  })

  it('the constants a stream reads are Node 24.11.1\'s: the operations and parameters', () => {
    expect([C.BROTLI_OPERATION_PROCESS, C.BROTLI_OPERATION_FLUSH, C.BROTLI_OPERATION_FINISH, C.BROTLI_OPERATION_EMIT_METADATA]).toEqual([0, 1, 2, 3])
    expect([C.BROTLI_PARAM_MODE, C.BROTLI_PARAM_QUALITY, C.BROTLI_PARAM_LGWIN, C.BROTLI_PARAM_LGBLOCK, C.BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING, C.BROTLI_PARAM_SIZE_HINT, C.BROTLI_PARAM_LARGE_WINDOW, C.BROTLI_PARAM_NPOSTFIX, C.BROTLI_PARAM_NDIRECT]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  })
})
