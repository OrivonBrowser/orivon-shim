// A crafted RSA public key (a modulus above 16384 bits, an exponent not below the modulus, or above 3072 bits of modulus an
// exponent of more than 64 bits) must never reach an exponentiation, whichever call carries it: OpenSSL runs no public
// operation with it, and Node answers at once. `createVerify` gives false, `publicEncrypt` and `publicDecrypt` throw
// `ERR_OSSL_RSA_BAD_E_VALUE` or `ERR_OSSL_RSA_MODULUS_TOO_LARGE`, and `encapsulate` fails here. The gate is held to Node's
// answer for each key, and to the work done: the package that exponentiates (crypto-browserify's functions) and the page's
// own `power` count the calls that reach them, so no assertion stands on a clock.

import * as nodeCrypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const reached = vi.hoisted(() => ({ publicEncrypt: 0, publicDecrypt: 0, verify: 0, power: 0 }))

vi.mock('crypto-browserify', async (importOriginal) => {
  const { default: real } = await importOriginal<{ default: Record<string, (...args: unknown[]) => unknown> }>()
  const counted = (name: 'publicEncrypt' | 'publicDecrypt') => (...args: unknown[]) => { reached[name]++; return Reflect.apply(real[name]!, real, args) }
  const createVerify = (algorithm: string): { verify: (...args: unknown[]) => unknown } => {
    const instance = real.createVerify!(algorithm) as unknown as { verify: (this: unknown, ...args: unknown[]) => unknown }
    const own = instance.verify
    instance.verify = function (this: unknown, ...args: unknown[]) { reached.verify++; return Reflect.apply(own, this, args) }
    return instance
  }
  return { default: { ...real, publicEncrypt: counted('publicEncrypt'), publicDecrypt: counted('publicDecrypt'), createVerify } }
})

vi.mock('../crypto-curves.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../crypto-curves.js')>()
  return { ...actual, power: (...args: Parameters<typeof actual.power>) => { reached.power++; return actual.power(...args) } }
})

const page = await import('../crypto.js')

type Api = typeof nodeCrypto
const shim = page as unknown as Api
const real = nodeCrypto

beforeEach(() => { reached.publicEncrypt = 0; reached.publicDecrypt = 0; reached.verify = 0; reached.power = 0 })

/** A random odd number of exactly `bits` bits, as the base64url text a JWK holds. */
function randomNumber (bits: number): string {
  const bytes = nodeCrypto.randomBytes(Math.ceil(bits / 8))
  const spare = bytes.length * 8 - bits
  bytes[0] = (bytes[0]! & (0xff >> spare)) | (0x80 >> spare)
  bytes[bytes.length - 1] = bytes[bytes.length - 1]! | 1
  return bytes.toString('base64url')
}

interface Crafted { label: string, jwk: { kty: 'RSA', n: string, e: string }, size: number, error: string }
const craft = (label: string, nBits: number, eBits: number, error: string): Crafted => ({
  label, jwk: { kty: 'RSA', n: randomNumber(nBits), e: eBits === 17 ? 'EQ' : randomNumber(eBits) }, size: Math.ceil(nBits / 8), error
})

const BAD_E = 'ERR_OSSL_RSA_BAD_E_VALUE'
const TOO_LARGE = 'ERR_OSSL_RSA_MODULUS_TOO_LARGE'
// Every one of them has the page exponentiate for seconds, and Node refuse at once.
const REFUSED: Crafted[] = [
  craft('a 4096-bit modulus with an exponent of 4000 bits', 4096, 4000, BAD_E),
  craft('a 3073-bit modulus with an exponent of 65 bits', 3073, 65, BAD_E),
  craft('a 1024-bit modulus with an exponent of 2048 bits', 1024, 2048, BAD_E),
  craft('a 2048-bit modulus with an exponent of 2049 bits', 2048, 2049, BAD_E),
  craft('a 16385-bit modulus with a small exponent', 16385, 17, TOO_LARGE),
  craft('a 20000-bit modulus with a small exponent', 20000, 17, TOO_LARGE),
  craft('a 16385-bit modulus with an exponent of the same size', 16385, 16385, TOO_LARGE)
]

/** The keys OpenSSL does run an operation with, at the edges of its limits. */
const ACCEPTED: Crafted[] = [
  craft('a 3072-bit modulus with an exponent of 200 bits', 3072, 200, ''),
  craft('a 1024-bit modulus with an exponent of 64 bits', 1024, 64, '')
]

const key = (api: Api, jwk: object): nodeCrypto.KeyObject => api.createPublicKey({ key: jwk, format: 'jwk' } as nodeCrypto.JsonWebKeyInput)

interface Failure { name: string, code: string | undefined, message: string, library: string | undefined, reason: string | undefined, stack: string[] | undefined, keys: string[] }
function failureOf (call: () => unknown): Failure | { value: unknown } {
  try {
    return { value: call() }
  } catch (error) {
    const e = error as Error & { code?: string, library?: string, reason?: string, opensslErrorStack?: string[] }
    return { name: e.name, code: e.code, message: e.message, library: e.library, reason: e.reason, stack: e.opensslErrorStack, keys: Object.keys(e).sort() }
  }
}

describe('a public RSA key OpenSSL runs no operation with', () => {
  describe.each(REFUSED)('$label', ({ jwk, size, error }) => {
    const signature = Buffer.alloc(size, 1)
    const data = Buffer.from('hello')

    it('createVerify answers false, with no exponentiation', () => {
      expect(real.createVerify('sha256').update('x').verify(key(real, jwk), signature)).toBe(false)
      expect(shim.createVerify('sha256').update('x').verify(key(shim, jwk), signature)).toBe(false)
      expect(reached.verify).toBe(0)
      expect(reached.power).toBe(0)
    })

    it('createVerify answers false for a PEM text and for a key read from a private key, as for a KeyObject', () => {
      const pem = key(shim, jwk).export({ type: 'spki', format: 'pem' })
      expect(shim.createVerify('sha256').update('x').verify(pem, signature)).toBe(false)
      expect(shim.createVerify('sha256').update('x').verify({ key: pem }, signature)).toBe(false)
      expect(reached.verify).toBe(0)
    })

    it('createVerify checks the signature argument first, as Node does', () => {
      const failure = (api: Api): unknown => failureOf(() => api.createVerify('sha256').update('x').verify(key(api, jwk), 123 as unknown as Buffer))
      expect(failure(shim)).toEqual(failure(real))
      expect(reached.verify).toBe(0)
    })

    it(`publicEncrypt throws ${error} as Node does, with no exponentiation`, () => {
      const outcome = (api: Api): unknown => failureOf(() => api.publicEncrypt(key(api, jwk), data))
      expect(outcome(real)).toMatchObject({ code: error })
      expect(outcome(shim)).toEqual(outcome(real))
      expect(failureOf(() => shim.publicEncrypt({ key: key(shim, jwk).export({ type: 'spki', format: 'pem' }), padding: nodeCrypto.constants.RSA_PKCS1_PADDING }, data)))
        .toEqual(failureOf(() => real.publicEncrypt({ key: key(real, jwk), padding: nodeCrypto.constants.RSA_PKCS1_PADDING }, data)))
      expect(reached.publicEncrypt).toBe(0)
      expect(reached.power).toBe(0)
    })

    it(`publicDecrypt throws ${error} as Node does, with its error stack and no exponentiation`, () => {
      const outcome = (api: Api): unknown => failureOf(() => api.publicDecrypt(key(api, jwk), signature))
      expect(outcome(real)).toMatchObject({ code: error })
      expect(outcome(shim)).toEqual(outcome(real))
      expect(failureOf(() => shim.publicDecrypt({ key: key(shim, jwk).export({ type: 'spki', format: 'pem' }), padding: nodeCrypto.constants.RSA_NO_PADDING }, signature)))
        .toEqual(failureOf(() => real.publicDecrypt({ key: key(real, jwk), padding: nodeCrypto.constants.RSA_NO_PADDING }, signature)))
      expect(reached.publicDecrypt).toBe(0)
      expect(reached.power).toBe(0)
    })

    it('publicEncrypt and publicDecrypt check the buffer before the key, as Node does', () => {
      for (const name of ['publicEncrypt', 'publicDecrypt'] as const) {
        const outcome = (api: Api): unknown => failureOf(() => api[name](key(api, jwk), 123 as unknown as Buffer))
        expect(outcome(shim)).toEqual(outcome(real))
      }
      expect(reached.publicEncrypt + reached.publicDecrypt).toBe(0)
    })

    it('encapsulate fails with ERR_CRYPTO_OPERATION_FAILED, in both forms, with no exponentiation', async () => {
      // Node 24.11.1 returns a random shared key and a ciphertext of zeros here, with no error.
      const made = real.encapsulate(key(real, jwk))!
      expect(made.ciphertext.every((byte) => byte === 0)).toBe(true)
      const sync = failureOf(() => shim.encapsulate(key(shim, jwk)))
      expect(sync).toMatchObject({ code: 'ERR_CRYPTO_OPERATION_FAILED', message: 'Failed to perform encapsulation' })
      const asynchronous = await new Promise<Error | null>((resolve) => { shim.encapsulate(key(shim, jwk), (failure) => resolve(failure)) })
      expect(asynchronous?.message).toBe('Deriving bits failed')
      expect(reached.power).toBe(0)
    })
  })

  describe.each(ACCEPTED)('$label, which OpenSSL runs a public operation with', ({ jwk, size }) => {
    it('still reaches the package and the exponentiation', () => {
      // The crafted key has no matching private key: the operations run and fail on their padding, as Node's do.
      const signature = Buffer.alloc(size, 1)
      shim.createVerify('sha256').update('x').verify(key(shim, jwk), signature)
      expect(reached.verify).toBe(1)
      expect(failureOf(() => shim.publicDecrypt(key(shim, jwk), signature))).toHaveProperty('name')
      expect(reached.publicDecrypt).toBe(1)
      shim.publicEncrypt(key(shim, jwk), Buffer.from('x'))
      expect(reached.publicEncrypt).toBe(1)
      const made = shim.encapsulate(key(shim, jwk))!
      expect(made.ciphertext.length).toBe(size)
      expect(made.ciphertext.every((byte) => byte === 0)).toBe(false)
      expect(reached.power).toBeGreaterThan(0)
    })
  })

  it('a key the page cannot read gets the package\'s own failure, as before', () => {
    expect(failureOf(() => shim.publicEncrypt('not a key', Buffer.from('x')))).toHaveProperty('name')
    expect(reached.publicEncrypt).toBe(1)
  })

  it('an EC key goes to the package untouched', () => {
    const { publicKey } = real.generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const pem = publicKey.export({ type: 'spki', format: 'pem' })
    const signature = real.createSign('sha256').update('x').sign(real.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey)
    expect(shim.createVerify('sha256').update('x').verify(pem, signature)).toBe(false)
    expect(reached.verify).toBe(1)
  })
})
