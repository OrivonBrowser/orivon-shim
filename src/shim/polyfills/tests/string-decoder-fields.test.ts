// The page's StringDecoder beside Node's: the same chunks, split at every place, give the same strings and leave the
// same `lastChar`, `lastNeed` and `lastTotal`; names and refusals are Node's.

import { StringDecoder as NodeStringDecoder } from 'node:string_decoder'
import { describe, expect, it } from 'vitest'
import { StringDecoder } from '../string-decoder.js'

type Decoder = InstanceType<typeof StringDecoder>
type Make = (encoding?: unknown) => Decoder

const real: Make = (encoding) => new NodeStringDecoder(encoding as BufferEncoding) as unknown as Decoder
const shim: Make = (encoding) => new StringDecoder(encoding as string)

const ENCODINGS = ['utf8', 'utf16le', 'ucs2', 'base64', 'base64url', 'ascii', 'latin1', 'binary', 'hex']

/** Bytes that hit every branch: marks, whole and cut characters, bad bytes, lone and paired surrogates. */
const SAMPLES: number[][] = [
  [0xEF, 0xBB, 0xBF, 0x61, 0x62],
  [0xFF, 0xFE, 0x61, 0x00],
  [0xE2, 0x82, 0xAC, 0xF0, 0x9F, 0x98, 0x80],
  [0xF0, 0x9F, 0x41, 0xC3, 0x28, 0x80, 0x80, 0x80, 0x80, 0x80],
  [0xC3, 0xC3, 0xA9, 0xF8, 0xFE, 0xE2],
  [0xED, 0xA0, 0x80, 0xC0, 0xAF],
  [0x3D, 0xD8, 0x4D, 0xDC, 0x3D, 0xD8, 0x61, 0x00],
  [0x00, 0xD8, 0x00, 0xD8, 0x00, 0xDC, 0x41],
  [0x41, 0x42, 0x43, 0x44, 0x45]
]

function observe (decoder: Decoder, chunks: number[][]): unknown[] {
  const seen: unknown[] = []
  for (const chunk of chunks) seen.push(decoder.write(Uint8Array.from(chunk)), decoder.lastNeed, decoder.lastTotal, [...decoder.lastChar.subarray(0, decoder.lastTotal - decoder.lastNeed)])
  seen.push(decoder.end(), decoder.lastNeed, decoder.lastTotal, decoder.write(Uint8Array.of(0x61)))
  return seen
}

/** Every split of a sample into one, two or three chunks, and one byte at a time. */
function splits (bytes: number[]): number[][][] {
  const out: number[][][] = [[bytes], bytes.map((byte) => [byte])]
  for (let a = 1; a < bytes.length; a++) {
    for (let b = a; b < bytes.length; b++) out.push([bytes.slice(0, a), bytes.slice(a, b), bytes.slice(b)])
  }
  return out
}

describe('StringDecoder beside Node', () => {
  it.each(ENCODINGS)('decodes every split of every sample as Node does: %s', (encoding) => {
    for (const sample of SAMPLES) {
      for (const chunks of splits(sample)) {
        expect([sample, chunks, observe(shim(encoding), chunks)]).toEqual([sample, chunks, observe(real(encoding), chunks)])
      }
    }
  })

  it.each(['utf8', 'utf16le', 'base64'])('decodes random bytes cut at random places as Node does: %s', (encoding) => {
    let seed = 12345
    const next = (limit: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % limit }
    const bytes = [0x41, 0x80, 0xBF, 0xC3, 0xE2, 0xED, 0xF0, 0xF4, 0xD8, 0xDC, 0x00, 0xFF]
    for (let run = 0; run < 400; run++) {
      const chunks = Array.from({ length: 1 + next(5) }, () => Array.from({ length: next(7) }, () => bytes[next(bytes.length)] as number))
      expect([chunks, observe(shim(encoding), chunks)]).toEqual([chunks, observe(real(encoding), chunks)])
    }
  })

  it('names the encoding as Node does, and refuses what Node refuses', () => {
    const answer = (make: Make, name: unknown): unknown => {
      try { return make(name).encoding } catch (error) { const e = error as Error & { code?: string }; return [e.name, e.code, e.message] }
    }
    for (const name of [undefined, null, '', 'UTF-8', 'ucs2', 'UCS-2', 'Binary', 'base64url', 'bogus', 5, {}]) {
      expect(answer(shim, name)).toEqual(answer(real, name))
    }
  })

  it('takes a string as it is, refuses what is no view, and serves `text` and `end(chunk)` as Node does', () => {
    const run = (make: Make): unknown[] => {
      const seen: unknown[] = [make().write('abc'), make('utf16le').end(Uint8Array.of(0x61, 0, 0x62))]
      const held = make()
      held.write(Uint8Array.of(0xE2))
      seen.push(held.text(Uint8Array.of(0x78, 0x79, 0x7A), 1), held.lastNeed)
      seen.push(make('utf8').write(new DataView(Uint8Array.of(0x61).buffer) as unknown as Uint8Array))
      for (const bad of [5, null, undefined, {}]) {
        try { seen.push(make().write(bad as unknown as Uint8Array)) } catch (error) { const e = error as Error & { code?: string }; seen.push([e.code, e.message]) }
      }
      return seen
    }
    expect(run(shim)).toEqual(run(real))
  })

  it('has Node\'s shape: the arities, the accessors, `call` on a plain object, and the refusal of another `this`', () => {
    const shape = (Ctor: typeof StringDecoder): unknown[] => {
      const target = Object.create(Ctor.prototype) as Decoder
      ;(Ctor as unknown as (this: Decoder, name: string) => void).call(target, 'ucs2')
      let refused: unknown
      try { Ctor.prototype.write.call({} as Decoder, Uint8Array.of(1)) } catch (error) { refused = [(error as { code?: string }).code, (error as Error).message] }
      const { write, end, text } = Ctor.prototype
      return [target.encoding, Ctor.length, write.length, end.length, text.length, Ctor.name, write.name,
        ['lastChar', 'lastNeed', 'lastTotal'].map((key) => Object.getOwnPropertyDescriptor(Ctor.prototype, key)?.enumerable), refused]
    }
    expect(shape(StringDecoder)).toEqual(shape(NodeStringDecoder as unknown as typeof StringDecoder))
  })
})
