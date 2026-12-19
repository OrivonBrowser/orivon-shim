// `crypto.hkdf` and `hkdfSync` (polyfills/crypto-kdf.ts): the keys of RFC 5869, every digest name Node accepts and the
// key each makes, the bytes an argument may be, and every argument error, each held to Node's own `node:crypto`.

import { spawnSync } from 'node:child_process'
import { createSecretKey as nodeCreateSecretKey, generateKeyPairSync, hkdf as nodeHkdf, hkdfSync as nodeHkdfSync, getHashes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import crypto, { createPrivateKey, createPublicKey, createSecretKey, hkdf, hkdfSync } from '../crypto.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'
import { callbackOutcome, hexOf, outcomeOf, WRONG_VALUES } from './crypto-kdf-compare.js'

afterEach(() => { vi.restoreAllMocks() })

const bytes = (from: number, to: number): Uint8Array => Uint8Array.from({ length: to - from + 1 }, (_, index) => from + index)
const fill = (value: number, length: number): Uint8Array => new Uint8Array(length).fill(value)

/** The test cases of RFC 5869 appendix A that take a hash of this build: 1 to 3 with SHA-256, 4 with SHA-1. */
const RFC_5869: ReadonlyArray<readonly [string, string, Uint8Array, Uint8Array, Uint8Array, number, string]> = [
  ['A.1', 'sha256', fill(0x0b, 22), bytes(0, 12), bytes(0xf0, 0xf9), 42, '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865'],
  ['A.2', 'sha256', bytes(0, 0x4f), bytes(0x60, 0xaf), bytes(0xb0, 0xff), 82, 'b11e398dc80327a1c8e7f78c596a49344f012eda2d4efad8a050cc4c19afa97c59045a99cac7827271cb41c65e590e09da3275600c2f09b8367793a9aca3db71cc30c58179ec3e87c14c01d5c1f3434f1d87'],
  ['A.3', 'sha256', fill(0x0b, 22), new Uint8Array(0), new Uint8Array(0), 42, '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8'],
  ['A.4', 'sha1', fill(0x0b, 11), bytes(0, 12), bytes(0xf0, 0xf9), 42, '085a01ea1b10f36933068b56efa5ad81a4f14b822f5b091568a9cdd4f155fda2c22e422478d305f3f896']
]

describe('crypto.hkdfSync', () => {
  it('is the same function by name and by default export, and no longer a refusal', () => {
    expect(crypto.hkdfSync).toBe(hkdfSync)
    expect(crypto.hkdf).toBe(hkdf)
    expect(() => hkdfSync('sha256', 'key', 'salt', 'info', 16)).not.toThrow()
  })

  it.each(RFC_5869)('derives the key of RFC 5869 %s, as Node does', (_name, digest, ikm, salt, info, length, okm) => {
    const derived = hkdfSync(digest, ikm, salt, info, length)
    expect(derived).toBeInstanceOf(ArrayBuffer)
    expect(hexOf(derived)).toBe(okm)
    expect(hexOf(nodeHkdfSync(digest, ikm, salt, info, length))).toBe(okm)
  })

  it('answers an ArrayBuffer of exactly the length asked, a fresh one each time', () => {
    const first = hkdfSync('sha256', 'key', 'salt', 'info', 16)
    const second = hkdfSync('sha256', 'key', 'salt', 'info', 16)
    expect(first.byteLength).toBe(16)
    expect(first).not.toBe(second)
    expect(first.slice(0)).toEqual(second.slice(0))
  })

  it('takes each digest name Node takes, in any case, and makes the key Node makes', () => {
    const names = new Set<string>([
      ...getHashes(), 'Sha256', 'SHA-256', 'SHA2-256', 'sha-224', 'SHA2-224', 'SHA2-384', 'SHA-384', 'SHA2-512', 'SHA-512', 'sha-512/224', 'SHA2-512/256', 'MD5', 'ripemd-160',
      'RSA-sha256', 'blake2b-512', 'BLAKE2S-256', 'dss1', 'ssl3-md5', '2.16.840.1.101.3.4.2.1', '1.3.14.3.2.26', '2.16.840.1.101.3.4.2.8', '1.3.36.3.2.1', '1.2.840.113549.2.5',
      'md4', 'MDC2', 'whirlpool', 'SHAKE-128', 'shake256', 'nope', '', 'SHA 256', 'sha256 ', 'sha256  ', ' sha256', 'sha256\t', 'sha256\0', 'sha256\0nope', 'sha256,', ' '
    ])
    const refused = (name: string): boolean => /^(sm3|rsa-sm3|sm3withrsaencryption|md5-sha1|1\.2\.156\.10197\.1\.401)$/i.test(name)
    for (const name of names) {
      const node = outcomeOf(() => nodeHkdfSync(name, 'key', 'salt', 'info', 20))
      const shim = outcomeOf(() => hkdfSync(name, 'key', 'salt', 'info', 20))
      // The two digests no hash of this build stands for are refused by name where Node derives.
      if (refused(name)) {
        expect(node, name).toHaveProperty('value')
        expect(shim, name).toEqual({ error: expect.objectContaining({ name: 'OrivonShimError' }) })
      } else expect(shim, name).toEqual(node)
    }
  })

  it('bounds the length by 255 digests of the digest, per digest, as Node does', () => {
    for (const name of ['sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'sha512-224', 'sha512-256', 'sha3-224', 'sha3-256', 'sha3-384', 'sha3-512', 'md5', 'ripemd160', 'blake2b512', 'blake2s256', 'sm3', 'md5-sha1', 'shake128', 'shake256', 'md4', 'whirlpool']) {
      const size = { sha1: 20, sha224: 28, sha256: 32, sha384: 48, sha512: 64, 'sha512-224': 28, 'sha512-256': 32, 'sha3-224': 28, 'sha3-256': 32, 'sha3-384': 48, 'sha3-512': 64, md5: 16, ripemd160: 20, blake2b512: 64, blake2s256: 32, sm3: 32, 'md5-sha1': 36, shake128: 16, shake256: 32, md4: 16, whirlpool: 64 }[name] as number
      const node = outcomeOf(() => nodeHkdfSync(name, 'key', 'salt', 'info', 255 * size + 1))
      expect(node, name).toEqual({ error: expect.objectContaining({ code: 'ERR_CRYPTO_INVALID_KEYLEN' }) })
      expect(outcomeOf(() => hkdfSync(name, 'key', 'salt', 'info', 255 * size + 1)), name).toEqual(node)
      if (name !== 'sm3' && name !== 'md5-sha1' && !/^(shake|md4|whirlpool)/.test(name)) {
        expect(outcomeOf(() => hkdfSync(name, 'key', 'salt', 'info', 255 * size)), name).toEqual(outcomeOf(() => nodeHkdfSync(name, 'key', 'salt', 'info', 255 * size)))
      }
    }
  })

  it('takes a string, a Buffer, any view with its offset, an ArrayBuffer or a SharedArrayBuffer for key, salt and info', () => {
    const whole = new Uint8Array(32).map((_, index) => index * 7)
    const forms: ReadonlyArray<readonly [string, () => unknown]> = [
      ['a string', () => 'a key é中'], ['an empty string', () => ''], ['a Buffer', () => Buffer.from('abc')], ['a Uint8Array', () => whole.slice(0, 5)],
      ['a window of a larger buffer', () => new Uint8Array(whole.buffer, 3, 9)], ['a Uint16Array', () => new Uint16Array(whole.buffer, 2, 4)], ['a Float64Array', () => new Float64Array(whole.buffer, 8, 2)],
      ['a DataView', () => new DataView(whole.buffer, 5, 7)], ['an ArrayBuffer', () => whole.slice(0, 11).buffer], ['a SharedArrayBuffer', () => new SharedArrayBuffer(6)],
      ['a view over a SharedArrayBuffer', () => new Uint8Array(new SharedArrayBuffer(6)).fill(3)], ['a lone surrogate', () => 'a\ud800b']
    ]
    for (const [label, make] of forms) {
      for (const slot of ['key', 'salt', 'info'] as const) {
        const call = (run: typeof hkdfSync): unknown => run('sha256', slot === 'key' ? make() : 'key', slot === 'salt' ? make() : 'salt', slot === 'info' ? make() : 'info', 24)
        expect(outcomeOf(() => call(hkdfSync)), `${slot} as ${label}`).toEqual(outcomeOf(() => call(nodeHkdfSync as typeof hkdfSync)))
      }
    }
  })

  it('reads the bytes when called: a later write by the app changes nothing the call made', () => {
    const key = Buffer.from('key')
    const before = hexOf(hkdfSync('sha256', key, 'salt', 'info', 16))
    key.fill(0)
    expect(hexOf(hkdfSync('sha256', Buffer.from('key'), 'salt', 'info', 16))).toBe(before)
  })

  it('takes info of 1024 bytes and refuses 1025 as Node does', () => {
    for (const size of [0, 1024, 1025, 5000]) {
      expect(outcomeOf(() => hkdfSync('sha256', 'key', 'salt', Buffer.alloc(size), 8))).toEqual(outcomeOf(() => nodeHkdfSync('sha256', 'key', 'salt', Buffer.alloc(size), 8)))
    }
  })

  it('takes a secret KeyObject for the key, and makes the key Node makes from the same bytes', () => {
    const key = createSecretKey(Buffer.from('key'))
    expect(hexOf(hkdfSync('sha256', key, 'salt', 'info', 16))).toBe(hexOf(nodeHkdfSync('sha256', nodeCreateSecretKey(Buffer.from('key')), 'salt', 'info', 16)))
    expect(hexOf(hkdfSync('sha256', key, 'salt', 'info', 16))).toBe(hexOf(nodeHkdfSync('sha256', 'key', 'salt', 'info', 16)))
  })

  it('reads the bytes of a KeyObject when called, and leaves the key as it was', () => {
    const key = createSecretKey(Buffer.from('key'))
    const before = hexOf(hkdfSync('sha256', key, 'salt', 'info', 16))
    const exported = (key as unknown as { export: () => Buffer }).export()
    exported.fill(0)
    expect(hexOf(hkdfSync('sha256', key, 'salt', 'info', 16))).toBe(before)
  })

  it('refuses an object that only looks like a secret key, as Node does, without calling its export', () => {
    const lookAlike = (): { type: string, export: () => Buffer } => ({ type: 'secret', export: vi.fn(() => Buffer.from('key')) })
    for (const [label, call] of [
      ['hkdfSync', (key: unknown) => hkdfSync('sha256', key as never, 'salt', 'info', 16)],
      ['hkdf', (key: unknown) => hkdf('sha256', key as never, 'salt', 'info', 16, () => {})]
    ] as const) {
      const fake = lookAlike()
      expect(() => call(fake), label).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: expect.stringContaining('The "ikm" argument must be of type string or an instance of SecretKeyObject') }))
      expect(fake.export, label).not.toHaveBeenCalled()
    }
    const message = (call: () => unknown): string => { try { call(); return 'returns' } catch (error) { return (error as Error).message } }
    expect(message(() => hkdfSync('sha256', lookAlike() as never, 'salt', 'info', 16))).toBe(message(() => nodeHkdfSync('sha256', lookAlike() as never, 'salt', 'info', 16)))
  })

  it('refuses a public or a private KeyObject with the error the other functions give a key of the wrong type', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const page = { public: createPublicKey(publicKey.export({ format: 'pem', type: 'spki' })), private: createPrivateKey(privateKey.export({ format: 'pem', type: 'pkcs8' })) }
    for (const [type, key] of Object.entries(page)) {
      expect(() => hkdfSync('sha256', key, 'salt', 'info', 16), type).toThrow(expect.objectContaining({ code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', message: `Invalid key object type ${type}, expected secret.` }))
    }
  })

  describe('answers a wrong argument with the error Node answers, to the word', () => {
    const position: ReadonlyArray<readonly [string, number]> = [['digest', 0], ['key', 1], ['salt', 2], ['info', 3], ['length', 4]]
    for (const [name, index] of position) {
      it(`for the ${name}`, () => {
        for (const [label, value] of WRONG_VALUES) {
          // A whole number past 2^32 is a length Node's process does not survive: the next case holds it.
          if (name === 'length' && value === 2 ** 40) continue
          const args = ['sha256', 'key', 'salt', 'info', 16]
          args[index] = value as never
          const node = outcomeOf(() => (nodeHkdfSync as (...rest: unknown[]) => ArrayBuffer)(...args))
          expect(outcomeOf(() => (hkdfSync as (...rest: unknown[]) => ArrayBuffer)(...args)), `${name} as ${label}`).toEqual(node)
        }
      })
    }

    it('for a length that is out of range, an integer or too long for the digest', () => {
      for (const length of [-1, 1.5, 2 ** 53, 2 ** 53 - 1 + 2, 8161, 255 * 32, 255 * 32 + 1, 1e21]) {
        expect(outcomeOf(() => hkdfSync('sha256', 'key', 'salt', 'info', length)), String(length)).toEqual(outcomeOf(() => nodeHkdfSync('sha256', 'key', 'salt', 'info', length)))
      }
    })

    it('for a derivation of no bytes, which Node cannot make either', () => {
      expect(outcomeOf(() => hkdfSync('sha256', 'key', 'salt', 'info', 0))).toEqual({ error: expect.objectContaining({ message: 'Deriving bits failed' }) })
      expect(outcomeOf(() => nodeHkdfSync('sha256', 'key', 'salt', 'info', 0))).toEqual({ error: expect.objectContaining({ message: 'Deriving bits failed' }) })
      expect(outcomeOf(() => hkdfSync('sha256', 'key', 'salt', 'info', -0))).toEqual({ error: expect.objectContaining({ message: 'Deriving bits failed' }) })
    })

    it('with a length no process of Node survives, a plain out-of-range error here', () => {
      for (const length of [2 ** 32, 2 ** 32 + 1, 2 ** 40]) {
        expect(outcomeOf(() => hkdfSync('sha256', 'key', 'salt', 'info', length))).toEqual({ error: expect.objectContaining({ code: 'ERR_CRYPTO_INVALID_KEYLEN' }) })
      }
      // The claim about Node, held in a process of its own that may not leave a core file behind.
      const script = "require('node:crypto').hkdfSync('sha256', 'key', 'salt', 'info', 2 ** 32)"
      const run = process.platform === 'win32'
        ? spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
        : spawnSync('/bin/sh', ['-c', 'ulimit -c 0 2>/dev/null; exec "$0" -e "$1"', process.execPath, script], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } })
      expect(run.status === 0, run.stderr).toBe(false)
      expect(run.stderr).toContain('Assertion failed')
    })
  })

  it('refuses by name a digest Node computes and this build has no hash for', () => {
    for (const name of ['sm3', 'RSA-SM3', 'sm3WithRSAEncryption', 'md5-sha1', 'MD5-SHA1']) {
      expect(() => hkdfSync(name, 'key', 'salt', 'info', 16), name).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.hkdfSync', reason: 'unimplemented' }))
      expect(() => hkdf(name, 'key', 'salt', 'info', 16, () => {}), name).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.hkdf' }))
    }
  })
})

describe('crypto.hkdf', () => {
  it('gives the callback null and the ArrayBuffer Node gives, after the call has returned', async () => {
    let early = true
    const result = await new Promise<{ error: Error | null, key: ArrayBuffer }>((resolve) => {
      hkdf('sha256', 'key', 'salt', 'info', 42, (error: Error | null, key: ArrayBuffer) => {
        expect(early).toBe(false)
        resolve({ error, key })
      })
      early = false
    })
    expect(result.error).toBeNull()
    expect(result.key).toBeInstanceOf(ArrayBuffer)
    expect(hexOf(result.key)).toBe(hexOf(nodeHkdfSync('sha256', 'key', 'salt', 'info', 42)))
  })

  it.each(RFC_5869)('derives the key of RFC 5869 %s through SubtleCrypto', async (_name, digest, ikm, salt, info, length, okm) => {
    const deriveBits = vi.spyOn(globalThis.crypto.subtle, 'deriveBits')
    expect(await callbackOutcome((callback) => { hkdf(digest, ikm, salt, info, length, callback) })).toEqual({ value: okm })
    expect(deriveBits).toHaveBeenCalledOnce()
  })

  it('leaves to SubtleCrypto sha1, sha256, sha384 and sha512, and computes the other digests itself', async () => {
    const deriveBits = vi.spyOn(globalThis.crypto.subtle, 'deriveBits')
    for (const [name, native] of [['sha1', true], ['SHA256', true], ['sha-384', true], ['rsa-sha512', true], ['sha224', false], ['sha3-256', false], ['sha512-256', false], ['md5', false], ['ripemd160', false], ['blake2b512', false]] as const) {
      deriveBits.mockClear()
      const node = await callbackOutcome((callback) => { nodeHkdf(name, 'key', 'salt', 'info', 30, callback) })
      expect(await callbackOutcome((callback) => { hkdf(name, 'key', 'salt', 'info', 30, callback) }), name).toEqual(node)
      expect(deriveBits.mock.calls.length, name).toBe(native ? 1 : 0)
    }
  })

  it('computes it itself where SubtleCrypto will not, an empty key among them', async () => {
    const importKey = vi.spyOn(globalThis.crypto.subtle, 'importKey').mockRejectedValue(new Error('refused'))
    expect(await callbackOutcome((callback) => { hkdf('sha256', '', '', '', 16, callback) })).toEqual(await callbackOutcome((callback) => { nodeHkdf('sha256', '', '', '', 16, callback) }))
    expect(importKey).toHaveBeenCalledOnce()
  })

  it('works where the page has no SubtleCrypto', async () => {
    vi.stubGlobal('crypto', undefined)
    try {
      expect(await callbackOutcome((callback) => { hkdf('sha256', 'key', 'salt', 'info', 16, callback) })).toEqual({ value: hexOf(nodeHkdfSync('sha256', 'key', 'salt', 'info', 16)) })
    } finally { vi.unstubAllGlobals() }
  })

  it('throws what Node throws before it starts, and calls back what Node calls back with after', async () => {
    const cases: ReadonlyArray<readonly [string, unknown[]]> = [
      ['a digest that is not one', ['nope', 'key', 'salt', 'info', 16]], ['a digest that is not a string', [5, 'key', 'salt', 'info', 16]], ['a length too long', ['sha256', 'key', 'salt', 'info', 8161]],
      ['no length', ['sha256', 'key', 'salt', 'info']], ['a length of no bytes', ['sha256', 'key', 'salt', 'info', 0]], ['a digest that cannot derive', ['shake128', 'key', 'salt', 'info', 16]],
      ['the empty key', ['sha256', '', 'salt', 'info', 16]], ['md4', ['md4', 'key', 'salt', 'info', 16]], ['info too long', ['sha256', 'key', 'salt', Buffer.alloc(2000), 16]]
    ]
    for (const [label, args] of cases) {
      expect(await callbackOutcome((callback) => { (hkdf as (...rest: unknown[]) => void)(...args, callback) }), label)
        .toEqual(await callbackOutcome((callback) => { (nodeHkdf as (...rest: unknown[]) => void)(...args, callback) }))
    }
  })

  it('wants a function for the callback, after it has checked everything else, as Node does', () => {
    for (const callback of [undefined, null, 5, 'x', {}, [], Symbol('s')]) {
      const asked = ['sha256', 'key', 'salt', 'info', 16, callback]
      expect(outcomeOf(() => (hkdf as (...rest: unknown[]) => unknown)(...asked))).toEqual(outcomeOf(() => (nodeHkdf as (...rest: unknown[]) => unknown)(...asked)))
    }
    expect(outcomeOf(() => (hkdf as (...rest: unknown[]) => unknown)('sha256', 5, 'salt', 'info', 16))).toEqual(outcomeOf(() => (nodeHkdf as (...rest: unknown[]) => unknown)('sha256', 5, 'salt', 'info', 16)))
  })

  it('hands what the callback throws to the process as an uncaught exception, as Node does', async () => {
    const capture = await capturing(async () => {
      hkdf('sha256', 'key', 'salt', 'info', 16, () => { throw new Error('hkdf callback threw') })
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expectUncaught(capture, ['hkdf callback threw'])
  })
})
