// `crypto.hash` (polyfills/crypto-hash.ts): Node 24's one-shot digest, its arguments, its encodings and its errors. Where
// the algorithm decides (the digest of the bytes) the answer is Node's; the algorithms the page's `createHash` lacks are
// asked in the bundled program of `bundler/tests/crypto-one-shot-page-build.test.ts`, since this suite's `createHash`
// is Node's own.

import { hash as nodeHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import crypto, { hash } from '../crypto.js'
import { outcomeOf } from './support/crypto-outcome.js'

type Hash = (...args: unknown[]) => unknown
const shimHash = hash as unknown as Hash
const realHash = nodeHash as unknown as Hash

const ALGORITHMS = ['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'ripemd160', 'rmd160', 'SHA256', 'MD5']
const INPUTS: Record<string, () => unknown> = {
  'abc': () => 'abc',
  'an empty string': () => '',
  'a string of multi-byte characters': () => 'é\u{1F600}',
  'a lone surrogate': () => '\ud800',
  'a Buffer': () => Buffer.from('abc'),
  'a Uint8Array': () => new Uint8Array([97, 98, 99]),
  'a view into a larger buffer': () => new Uint8Array([0, 97, 98, 99, 0]).subarray(1, 4),
  'a DataView': () => new DataView(new Uint8Array([97, 98]).buffer),
  'a Uint16Array': () => new Uint16Array([1, 2]),
  'a view on a SharedArrayBuffer': () => new Uint8Array(new SharedArrayBuffer(3)),
  'an ArrayBuffer': () => new ArrayBuffer(2),
  'a number': () => 5,
  'null': () => null,
  'undefined': () => undefined,
  'an object': () => ({})
}
const ENCODINGS: unknown[] = [
  undefined, 'hex', 'HEX', 'base64', 'Base64', 'base64url', 'buffer', 'BUFFER', 'Buffer', 'latin1', 'binary', 'ascii', 'utf8', 'utf-8',
  'ucs2', 'ucs-2', 'utf16le', '', 'foo', ' hex', 'hex ', 'latin-1', null, 5, true, {},
  // Quoted and escaped as `util.inspect` writes them, and cut at 128 characters.
  'a\\b', "it's", "it's \\", 'a\'b"c', 'a\'b"c`d', 'x\ny\t\x7f\x1b', '\ud800', 'y'.repeat(200)
]

describe('crypto.hash', () => {
  it('gives Node\'s digest for every algorithm the page has and every kind of input', () => {
    for (const algorithm of ALGORITHMS) {
      for (const [name, make] of Object.entries(INPUTS)) {
        expect(outcomeOf(() => shimHash(algorithm, make())), `${algorithm} of ${name}`).toEqual(outcomeOf(() => realHash(algorithm, make())))
      }
    }
  })

  it('gives Node\'s answer, or error, for every output encoding, given bare and as an option', () => {
    for (const encoding of ENCODINGS) {
      expect(outcomeOf(() => shimHash('md5', 'abc', encoding)), `bare ${String(encoding)}`).toEqual(outcomeOf(() => realHash('md5', 'abc', encoding)))
      expect(outcomeOf(() => shimHash('sha256', 'abc', { outputEncoding: encoding })), `option ${String(encoding)}`).toEqual(outcomeOf(() => realHash('sha256', 'abc', { outputEncoding: encoding })))
    }
  })

  it('hands back a Buffer for `buffer` and a string for the rest', () => {
    expect(hash('sha1', 'abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d')
    expect(hash('sha1', 'abc', 'buffer')).toBeInstanceOf(Uint8Array)
    expect(hash('sha1', 'abc', { outputEncoding: 'base64url' })).toBe('qZk-NkcGgWq6PiVxeFDCbJzQ2J0')
  })

  it('refuses an options argument that is not a string or an object, and one whose fields are wrong, as Node does', () => {
    const options: unknown[] = [null, 0, 1, false, true, [], () => {}, {}, { outputLength: 16 }, { outputLength: 4 }, { outputLength: 0 }, { outputLength: '4' },
      { outputLength: -1 }, { outputLength: 1.5 }, { outputLength: 2 ** 32 }, { outputLength: NaN }, { outputLength: undefined }, { outputEncoding: 5 },
      { outputEncoding: null }, { outputEncoding: 'buffer', outputLength: 16 }, { outputLength: 16, outputEncoding: 'foo' }]
    for (const value of options) {
      expect(outcomeOf(() => shimHash('md5', 'abc', value)), JSON.stringify(value)).toEqual(outcomeOf(() => realHash('md5', 'abc', value)))
    }
  })

  it('checks the algorithm first, then the input, then the options, as Node does', () => {
    for (const algorithm of [undefined, null, 1, 'nope', '']) {
      for (const input of [undefined, 5, 'abc']) {
        for (const options of [undefined, 'foo', 5, { outputLength: 1.5 }]) {
          // An algorithm Node knows and the page does not is not asked here: only a name nothing has.
          expect(outcomeOf(() => shimHash(algorithm, input, options)), `${String(algorithm)}, ${String(input)}, ${JSON.stringify(options)}`)
            .toEqual(outcomeOf(() => realHash(algorithm, input, options)))
        }
      }
    }
  })

  it('has Node\'s length and is the same function by name and by default export', () => {
    expect(hash.length).toBe(nodeHash.length)
    expect(crypto.hash).toBe(hash)
  })
})
