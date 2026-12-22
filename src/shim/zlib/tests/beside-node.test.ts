// Reference: Node on Linux.
// `zlib`'s gzip, deflate, raw and unzip families beside the local Node, on both codecs: the WebAssembly library, and
// pako where a page does not compile it. Compressed output must be Node's byte for byte, and each value, error and
// stream event must be Node's.

import nodeZlib from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

type Zlib = typeof nodeZlib
const node = nodeZlib

const WORDS = ['the', 'quick', 'brown', 'fox', 'lazy', 'dog', '{"id":', ',"name":', '\n', 'data']
function text (length: number): Buffer {
  let seed = 1
  const next = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n }
  let out = ''
  while (out.length < length) out += `${WORDS[next(WORDS.length)]!}${next(1000)} `
  return Buffer.from(out.slice(0, length))
}

const INPUTS: Record<string, Buffer> = { empty: Buffer.alloc(0), one: Buffer.from('a'), small: text(100), mid: text(70_000), big: text(1 << 20), zeros: Buffer.alloc(200_000), random: randomBytes(100_000) }
const DICTIONARY = Buffer.from('hello world dictionary')
const GZ = node.gzipSync('hello gzip')
const DF = node.deflateSync('hello deflate')
const WITH_DICTIONARY = node.deflateSync('hello world', { dictionary: DICTIONARY })
const RAW_WITH_DICTIONARY = node.deflateRawSync('hello world', { dictionary: DICTIONARY })

const flipped = (back: number): Buffer => {
  const copy = Buffer.from(GZ)
  copy[copy.length - back]! ^= 1
  return copy
}
const tail = (head: Buffer, bytes: string | number[]): Buffer => Buffer.concat([head, Buffer.from(bytes as string)])

/** A one-shot call, its value or what it threw, in a shape both realms share. */
const ONE_SHOT: Record<string, (zlib: any) => unknown> = {
  paddedGzip: (z) => z.gunzipSync(Buffer.concat([GZ, Buffer.alloc(9)])),
  threeMembers: (z) => z.gunzipSync(Buffer.concat([GZ, GZ, GZ])),
  junkAfterMember: (z) => z.gunzipSync(tail(GZ, 'junk')),
  halfMember: (z) => z.gunzipSync(tail(GZ, [0x1f, 0x8b])),
  junkAfterDeflate: (z) => z.inflateSync(tail(DF, 'junk')),
  junkRejected: (z) => z.inflateSync(tail(DF, 'junk'), { rejectGarbageAfterEnd: true }),
  notGzip: (z) => z.gunzipSync(Buffer.from('garbage garbage')),
  notDeflate: (z) => z.inflateSync(Buffer.from('garbage')),
  notRaw: (z) => z.inflateRawSync(Buffer.from('garbage')),
  truncated: (z) => z.gunzipSync(GZ.subarray(0, 10)),
  truncatedSyncFlush: (z) => z.gunzipSync(GZ.subarray(0, 15), { finishFlush: 2 }),
  nothing: (z) => z.inflateSync(Buffer.alloc(0)),
  badCrc: (z) => z.gunzipSync(flipped(6)),
  badLength: (z) => z.gunzipSync(flipped(1)),
  dictionary: (z) => z.inflateSync(WITH_DICTIONARY, { dictionary: DICTIONARY }),
  dictionaryMissing: (z) => z.inflateSync(WITH_DICTIONARY),
  dictionaryWrong: (z) => z.inflateSync(WITH_DICTIONARY, { dictionary: Buffer.from('nope') }),
  dictionaryRaw: (z) => z.inflateRawSync(RAW_WITH_DICTIONARY, { dictionary: DICTIONARY }),
  dictionaryRawMissing: (z) => z.inflateRawSync(RAW_WITH_DICTIONARY),
  dictionaryDeflate: (z) => z.deflateSync('hello world', { dictionary: DICTIONARY }),
  dictionaryArrayBuffer: (z) => z.deflateRawSync('hello world', { dictionary: new Uint8Array(DICTIONARY).buffer }),
  dictionaryString: (z) => z.deflateSync('a', { dictionary: 'x' }),
  overMaxOutput: (z) => z.gunzipSync(node.gzipSync(Buffer.alloc(100_000)), { maxOutputLength: 100 }),
  atMaxOutput: (z) => z.gunzipSync(GZ, { maxOutputLength: 10 }),
  maxOutputZero: (z) => z.gunzipSync(GZ, { maxOutputLength: 0 }),
  badLevel: (z) => z.deflateSync('a', { level: 99 }),
  stringLevel: (z) => z.deflateSync('a', { level: '9' }),
  badChunkSize: (z) => z.deflateSync('a', { chunkSize: 10 }),
  badWindowBits: (z) => z.deflateSync('a', { windowBits: 99 }),
  gzipWindow8: (z) => z.gzipSync('a', { windowBits: 8 }),
  rawWindow8: (z) => z.deflateRawSync('a', { windowBits: 8 }),
  inflateWindow9: (z) => z.inflateSync(DF, { windowBits: 9 }),
  badStrategy: (z) => z.deflateSync('a', { strategy: 99 }),
  badMemLevel: (z) => z.deflateSync('a', { memLevel: 0 }),
  badFlush: (z) => z.deflateSync('a', { flush: 9 }),
  number: (z) => z.deflateSync(42),
  noArgument: (z) => z.gunzipSync(),
  info: (z) => { const r = z.gzipSync('abc', { info: true }); return [Object.keys(r), r.engine.bytesWritten, r.engine.constructor.name] },
  infoWithJunk: (z) => { const r = z.inflateSync(tail(DF, 'junk'), { info: true }); return [String(r.buffer), r.engine.bytesWritten] },
  dataView: (z) => z.gzipSync(new DataView(new ArrayBuffer(8))),
  arrayBuffer: (z) => z.gunzipSync(new Uint8Array(GZ).buffer),
  codes: (z) => [z.codes, Object.isFrozen(z.codes)],
  keys: (z) => Object.keys(z).sort(),
  ownNames: (z) => Object.getOwnPropertyNames(z).sort(),
  chain: (z) => {
    const names: string[] = []
    for (let at = Object.getPrototypeOf(z.createGzip()); at !== null && names.length < 3; at = Object.getPrototypeOf(at)) names.push(at.constructor.name)
    return names
  },
  // Not `createGzip`: Node's is named `value`, the key its descriptor is written with, and the shim's has its own name.
  functionNames: (z) => ['Deflate', 'Gzip', 'gzip', 'gzipSync', 'crc32'].map((name) => `${String(z[name].name)}/${String(z[name].length)}`)
}

const shape = (value: unknown): unknown => ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') : value
const thrown = (error: any): unknown => ['threw', error.name, error.code, error.errno, error.message]
function settled (run: () => unknown): unknown {
  try { return JSON.parse(JSON.stringify(shape(run()) ?? null)) } catch (error) { return JSON.parse(JSON.stringify(thrown(error))) }
}

type Drive = (stream: any, seen: unknown[]) => void
const STREAMS: Record<string, [(zlib: any) => any, Drive]> = {
  params: [(z) => z.createDeflate(), (s, seen) => {
    s.write('a'.repeat(5000))
    s.params(1, 0, () => { seen.push('first'); s.write('b'.repeat(5000)); s.params(9, 2, () => { seen.push('second'); s.end('c'.repeat(100)) }) })
  }],
  paramsFromStored: [(z) => z.createDeflateRaw({ level: 0 }), (s, seen) => { s.write('abc'.repeat(500)); s.params(9, 0, () => { seen.push('done'); s.end('abc'.repeat(500)) }) }],
  paramsOnGzip: [(z) => z.createGzip(), (s, seen) => { s.write('abc'.repeat(500)); s.params(1, 0, () => { seen.push('done'); s.end('abc'.repeat(500)) }) }],
  reset: [(z) => z.createDeflate({ dictionary: DICTIONARY }), (s) => { s.reset(); s.end('hello world') }],
  flush: [(z) => z.createGzip(), (s, seen) => { s.write('abc'); s.flush(() => { seen.push('flushed'); s.flush(1, () => { s.end('def') }) }) }],
  manyWrites: [(z) => z.createGzip({ chunkSize: 64 }), (s) => { for (let i = 0; i < 300; i++) s.write(`line ${i}\n`); s.end() }],
  largeInput: [(z) => z.createGzip(), (s) => { s.end(INPUTS.big) }],
  largeOutput: [(z) => z.createGunzip(), (s) => { s.end(node.gzipSync(INPUTS.big!)) }],
  unzipByByte: [(z) => z.createUnzip(), (s) => { for (const byte of Buffer.concat([GZ, GZ])) s.write(Buffer.from([byte])); s.end() }],
  unzipDeflateByByte: [(z) => z.createUnzip(), (s) => { for (const byte of DF) s.write(Buffer.from([byte])); s.end() }],
  membersAcrossWrites: [(z) => z.createGunzip(), (s) => { s.write(GZ); s.write(GZ); s.end() }],
  garbage: [(z) => z.createGunzip(), (s) => { s.end('garbage garbage') }],
  junkAfter: [(z) => z.createInflate(), (s) => { s.write(DF); s.write('junk'); s.end() }],
  truncated: [(z) => z.createInflate(), (s) => { s.end(DF.subarray(0, 5)) }],
  overMaxOutput: [(z) => z.createGunzip({ maxOutputLength: 5 }), (s) => { s.end(GZ) }]
}

async function observe (zlib: Zlib, [make, drive]: [(zlib: any) => any, Drive]): Promise<unknown> {
  const stream = make(zlib)
  const seen: unknown[] = []
  const out: Buffer[] = []
  stream.on('data', (chunk: Buffer) => out.push(Buffer.from(chunk)))
  for (const event of ['finish', 'end']) stream.on(event, () => seen.push(event))
  stream.on('error', (error: unknown) => seen.push(thrown(error)))
  await new Promise<void>((resolve) => {
    const limit = setTimeout(resolve, 3000)
    stream.on('close', () => { seen.push('close'); clearTimeout(limit); setImmediate(resolve) })
    drive(stream, seen)
  })
  return JSON.parse(JSON.stringify({ seen, out: Buffer.concat(out).toString('base64'), bytesWritten: stream.bytesWritten }))
}

const RealModule = WebAssembly.Module
const realInstantiate = WebAssembly.instantiate

describe('a host that compiles WebAssembly only asynchronously', () => {
  it('runs the first stream on pako and takes the library once it has compiled', async () => {
    vi.resetModules()
    ;(WebAssembly as any).Module = function (): never { throw new RangeError('too large to compile synchronously') }
    try {
      const shim: any = (await import('../../polyfills/zlib.js')).default
      const { zlibEngineNow } = await import('../engine.js')
      expect(Buffer.from(shim.gzipSync('abc'))).toEqual(node.gzipSync('abc'))
      await vi.waitFor(() => { expect(zlibEngineNow()).toBeDefined() })
      expect(Buffer.from(shim.gzipSync('abc'))).toEqual(node.gzipSync('abc'))
    } finally {
      ;(WebAssembly as any).Module = RealModule
    }
  })
})

describe.each(['the WebAssembly library', 'pako, where the page compiles no WebAssembly'])('zlib on %s', (codec) => {
  let shim: any

  beforeAll(async () => {
    vi.resetModules()
    if (codec.startsWith('pako')) {
      ;(WebAssembly as any).Module = function (): never { throw new WebAssembly.CompileError('refused by policy') }
      ;(WebAssembly as any).instantiate = async () => { throw new WebAssembly.CompileError('refused by policy') }
    }
    shim = (await import('../../polyfills/zlib.js')).default
    const { zlibEngineNow } = await import('../engine.js')
    expect(zlibEngineNow() === undefined).toBe(codec.startsWith('pako'))
    // The engine is asked for at the first stream: ask now, while the refusal stands.
    shim.deflateSync('')
  })

  afterAll(() => {
    ;(WebAssembly as any).Module = RealModule
    ;(WebAssembly as any).instantiate = realInstantiate
  })

  it('writes Node\'s bytes at every level, strategy, memory level and window, and reads them back', () => {
    const different: string[] = []
    const same = (label: string, ours: Uint8Array, theirs: Uint8Array): void => { if (!Buffer.from(ours).equals(theirs)) different.push(label) }
    const options = [{ strategy: 1 }, { strategy: 2 }, { strategy: 3 }, { strategy: 4 }, { memLevel: 1 }, { memLevel: 9 }, { windowBits: 9 }, { windowBits: 8 }, { level: 0, chunkSize: 100 }]
    for (const [name, input] of Object.entries(INPUTS)) {
      for (const level of [-1, 0, 1, 3, 4, 6, 9]) {
        for (const call of ['deflateSync', 'gzipSync', 'deflateRawSync'] as const) same(`${call} ${name} level ${level}`, shim[call](input, { level }), node[call](input, { level }))
      }
      for (const option of options) {
        if (name === 'big' && 'chunkSize' in option) continue
        same(`deflateSync ${name} ${JSON.stringify(option)}`, shim.deflateSync(input, option), node.deflateSync(input, option))
      }
      same(`gunzipSync ${name}`, shim.gunzipSync(node.gzipSync(input)), input)
      same(`unzipSync ${name}`, shim.unzipSync(node.deflateSync(input)), input)
      same(`inflateRawSync ${name}`, shim.inflateRawSync(node.deflateRawSync(input)), input)
    }
    expect(different).toEqual([])
  }, 60_000)

  it.each(Object.keys(ONE_SHOT))('%s answers as Node does', (name) => {
    expect(settled(() => ONE_SHOT[name]!(shim))).toEqual(settled(() => ONE_SHOT[name]!(node)))
  })

  it.each(Object.keys(STREAMS))('the stream case %s gives Node\'s bytes, events and errors', async (name) => {
    expect(await observe(shim, STREAMS[name]!)).toEqual(await observe(node, STREAMS[name]!))
  })

  it('the callback forms report as Node does', async () => {
    const run = async (zlib: any): Promise<unknown> => JSON.parse(JSON.stringify([
      await new Promise((resolve) => zlib.gunzip(GZ, { maxOutputLength: 3 }, (error: any, value: unknown) => resolve([error && thrown(error), shape(value)]))),
      await new Promise((resolve) => zlib.inflate('xx', (error: any, value: unknown) => resolve([error && thrown(error), shape(value)]))),
      await new Promise((resolve) => zlib.deflate('x', { info: true }, (_error: unknown, value: any) => resolve([shape(value.buffer), value.engine.bytesWritten]))),
      settled(() => zlib.deflate('x'))
    ]))
    expect(await run(shim)).toEqual(await run(node))
  })
})
