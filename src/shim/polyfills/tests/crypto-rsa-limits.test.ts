// OpenSSL runs no public RSA operation with a modulus above 16384 bits, an exponent that is not below the modulus, or, above
// 3072 bits of modulus, an exponent of more than 64 bits: Node's `verify` answers `false` at once, even for a signature that
// is valid. A crafted key must not hold the page for seconds either, whether in being read (a number of 64 KiB) or in being
// used. The private operation has no such limits in Node, so it has none here. Every key below is held to Node's own answer.

import * as nodeCrypto from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import * as page from '../crypto.js'

interface Functions {
  createPublicKey: (key: unknown) => nodeCrypto.KeyObject
  createPrivateKey: (key: unknown) => nodeCrypto.KeyObject
  sign: (algorithm: string | null, data: Uint8Array, key: unknown) => Buffer
  verify: (algorithm: string | null, data: Uint8Array, key: unknown, signature: Uint8Array) => boolean
}
const shim = page as unknown as Functions
const real = nodeCrypto as unknown as Functions

const message = Buffer.from('hello')
/** DigestInfo of SHA-256 up to the digest itself. */
const SHA256_INFO = Buffer.from('3031300d060960864801650304020105000420', 'hex')

const toBigInt = (text: string): bigint => BigInt(`0x${Buffer.from(text, 'base64url').toString('hex')}`)
function toBase64Url (value: bigint): string {
  const hex = value.toString(16)
  return Buffer.from(hex.length % 2 === 1 ? `0${hex}` : hex, 'hex').toString('base64url')
}
const bitLength = (value: bigint): number => value.toString(2).length

function modPow (base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n
  for (let b = base % modulus, e = exponent; e > 0n; e >>= 1n) {
    if ((e & 1n) === 1n) result = (result * b) % modulus
    b = (b * b) % modulus
  }
  return result
}

function gcd (left: bigint, right: bigint): bigint {
  let [a, b] = [left, right]
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}

function inverse (value: bigint, modulus: bigint): bigint {
  let [a, b, x, y] = [value % modulus, modulus, 1n, 0n]
  while (b !== 0n) {
    const quotient = a / b
    ;[a, b] = [b, a - quotient * b]
    ;[x, y] = [y, x - quotient * y]
  }
  return ((x % modulus) + modulus) % modulus
}

/** EMSA-PKCS1-v1_5 of `message` under SHA-256, `size` bytes. */
function encoded (size: number): Buffer {
  const info = Buffer.concat([SHA256_INFO, nodeCrypto.createHash('sha256').update(message).digest()])
  return Buffer.concat([Buffer.from([0, 1]), Buffer.alloc(size - info.length - 3, 0xff), Buffer.from([0]), info])
}

/** A random odd number of exactly `bits` bits. */
function randomNumber (bits: number): bigint {
  const bytes = nodeCrypto.randomBytes(Math.ceil(bits / 8))
  const spare = bytes.length * 8 - bits
  bytes[0] = (bytes[0]! & (0xff >> spare)) | (0x80 >> spare)
  bytes[bytes.length - 1] = bytes[bytes.length - 1]! | 1
  return BigInt(`0x${bytes.toString('hex')}`)
}

/** The primes of a key of exactly `bits` bits (Node's own key generation gives no odd sizes), from which a key with any public exponent coprime to the Carmichael function can be made, with a valid signature. */
interface Parts { n: bigint, p: bigint, q: bigint, lambda: bigint, size: number }
function partsOf (bits: number): Parts {
  for (;;) {
    const p = nodeCrypto.generatePrimeSync(Math.ceil(bits / 2), { bigint: true })
    const q = nodeCrypto.generatePrimeSync(bits >> 1, { bigint: true })
    if (p === q || bitLength(p * q) !== bits) continue
    return { n: p * q, p, q, lambda: (p - 1n) * (q - 1n) / gcd(p - 1n, q - 1n), size: Math.ceil(bits / 8) }
  }
}

interface Crafted { publicJwk: Record<string, string>, privateJwk: Record<string, string>, signature: Buffer, e: bigint }
/** The key of `parts` with the smallest exponent at or above `from` (or the largest below it, going `down`) that is coprime to the order of the group, and a valid signature under it. */
function withExponent (parts: Parts, from: bigint, down = false): Crafted {
  const { n, p, q, lambda, size } = parts
  let e = from | 1n
  while (gcd(e, lambda) !== 1n) e += down ? -2n : 2n
  const d = inverse(e, lambda)
  const publicJwk = { kty: 'RSA', n: toBase64Url(n), e: toBase64Url(e) }
  const privateJwk = { ...publicJwk, d: toBase64Url(d), p: toBase64Url(p), q: toBase64Url(q), dp: toBase64Url(d % (p - 1n)), dq: toBase64Url(d % (q - 1n)), qi: toBase64Url(inverse(q, p)) }
  const signature = Buffer.from(toBase64Url(modPow(BigInt(`0x${encoded(size).toString('hex')}`), d, n)), 'base64url')
  return { publicJwk, privateJwk, signature: Buffer.concat([Buffer.alloc(size - signature.length), signature]), e }
}

const verifyWith = (api: Functions, jwk: Record<string, string>, signature: Buffer): boolean => api.verify('sha256', message, api.createPublicKey({ key: jwk, format: 'jwk' }), signature)

describe('a public operation OpenSSL refuses answers false, as Node does', () => {
  const small = {} as { parts: Parts }
  const edge = {} as { parts: Parts }
  const above = {} as { parts: Parts }
  beforeAll(() => {
    small.parts = partsOf(1024)
    edge.parts = partsOf(3072)
    above.parts = partsOf(3073)
  }, 120_000)

  /** A key whose signature is valid under its exponent: only the limits can make Node answer false. */
  const cases: ReadonlyArray<readonly [string, () => Crafted, boolean]> = [
    ['a 1024-bit modulus with an exponent just below it', () => withExponent(small.parts, small.parts.n - 2n, true), true],
    ['a 1024-bit modulus with an exponent above it', () => withExponent(small.parts, small.parts.n + 2n), false],
    ['a 1024-bit modulus with an exponent of 64 bits', () => withExponent(small.parts, 1n << 63n), true],
    ['a 3072-bit modulus with an exponent of 65 bits, which the modulus size still allows', () => withExponent(edge.parts, 1n << 64n), true],
    ['a 3072-bit modulus with an exponent of 200 bits', () => withExponent(edge.parts, 1n << 199n), true],
    ['a 3073-bit modulus with an exponent of 64 bits', () => withExponent(above.parts, 1n << 63n), true],
    ['a 3073-bit modulus with an exponent of 65 bits', () => withExponent(above.parts, 1n << 64n), false],
    ['a 3073-bit modulus with an exponent of 200 bits', () => withExponent(above.parts, 1n << 199n), false]
  ]
  it.each(cases)('%s', (_label, craft, accepted) => {
    const { publicJwk, signature } = craft()
    expect(verifyWith(real, publicJwk, signature)).toBe(accepted)
    expect(verifyWith(shim, publicJwk, signature)).toBe(accepted)
  })

  // With the exponent 1 the signature is the encoded digest itself, so a key of any size has a valid signature to refuse.
  it.each([[16384, true], [16385, false], [17000, false]] as const)('a %i-bit modulus', (bits, accepted) => {
    const publicJwk = { kty: 'RSA', n: toBase64Url(randomNumber(bits)), e: 'AQ' }
    const signature = encoded(Math.ceil(bits / 8))
    expect(verifyWith(real, publicJwk, signature)).toBe(accepted)
    expect(verifyWith(shim, publicJwk, signature)).toBe(accepted)
  })

  it('the private operation has no such limits: a key with an exponent of 65 bits signs, in Node and here, with the same bytes', () => {
    const { privateJwk, publicJwk, signature, e } = withExponent(above.parts, 1n << 64n)
    expect(bitLength(e)).toBe(65)
    const key = (api: Functions): nodeCrypto.KeyObject => api.createPrivateKey({ key: privateJwk, format: 'jwk' })
    expect(shim.sign('sha256', message, key(shim)).toString('hex')).toBe(real.sign('sha256', message, key(real)).toString('hex'))
    expect(shim.sign('sha256', message, key(shim)).toString('hex')).toBe(signature.toString('hex'))
    expect(verifyWith(shim, publicJwk, signature)).toBe(false)
  })
})

describe('a crafted key does not hold the page', () => {
  it('a public key of 16384 bits with an exponent of 16384 bits answers false at once', () => {
    const publicJwk = { kty: 'RSA', n: toBase64Url(randomNumber(16384)), e: toBase64Url(randomNumber(16384)) }
    const signature = nodeCrypto.randomBytes(2048)
    signature[0] = 0
    const key = shim.createPublicKey({ key: publicJwk, format: 'jwk' })
    const started = performance.now()
    expect(shim.verify('sha256', message, key, signature)).toBe(false)
    expect(performance.now() - started).toBeLessThan(100)
    expect(real.verify('sha256', message, real.createPublicKey({ key: publicJwk, format: 'jwk' }), signature)).toBe(false)
  })

  it.each([64 * 1024, 128 * 1024])('a number of %i bytes is read at once, from a JWK and from DER', (size) => {
    const n = randomNumber(size * 8)
    let started = performance.now()
    const key = shim.createPublicKey({ key: { kty: 'RSA', n: toBase64Url(n), e: 'AQAB' }, format: 'jwk' })
    expect(performance.now() - started).toBeLessThan(250)
    expect((key.export({ format: 'jwk' }) as Record<string, string>).n).toBe(toBase64Url(n))
    const der = key.export({ format: 'der', type: 'spki' }) as Buffer
    started = performance.now()
    const again = shim.createPublicKey({ key: der, format: 'der', type: 'spki' })
    expect(performance.now() - started).toBeLessThan(250)
    expect(again.equals(key)).toBe(true)
  })
})
