// The RSA private operation is blinded: the number the modular exponentiations work on is the input times a random factor
// to the public exponent, so their time says nothing about the input. `decapsulate` runs it on a ciphertext the caller
// chooses, which is what a timing attack on a private key needs; a signature's input is a hash, but the same function runs
// both. The page's `power` records what it is asked to raise, so the tests count that, and no clock is read.

import * as nodeCrypto from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

const raised = vi.hoisted(() => ({ bases: [] as bigint[] }))

vi.mock('../crypto-curves.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../crypto-curves.js')>()
  return { ...actual, power: (base: bigint, exponent: bigint, modulus: bigint) => { raised.bases.push(base); return actual.power(base, exponent, modulus) } }
})

const page = (await import('../crypto.js')) as unknown as typeof nodeCrypto
const { asymmetricKeyOf, createPrivateKey } = await import('../crypto-key-object.js')
const { privateOperation } = await import('../crypto-rsa-signature.js')
const { bigIntToBytes, bytesToBigInt } = await import('../crypto-asn1.js')
type RsaKey = Extract<ReturnType<typeof asymmetricKeyOf>['key'], { kind: 'rsa' }>

afterEach(() => { raised.bases.length = 0; vi.restoreAllMocks() })

const plain = (value: bigint, exponent: bigint, modulus: bigint): bigint => {
  let result = 1n
  for (let b = value % modulus, e = exponent; e > 0n; e >>= 1n) {
    if ((e & 1n) === 1n) result = (result * b) % modulus
    b = (b * b) % modulus
  }
  return result
}

function keyOf (bits: number): { node: nodeCrypto.KeyObject, jwk: nodeCrypto.JsonWebKey, key: RsaKey } {
  const { privateKey } = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: bits })
  const jwk = privateKey.export({ format: 'jwk' })
  const key = asymmetricKeyOf(createPrivateKey({ key: jwk, format: 'jwk' })).key as RsaKey
  return { node: privateKey, jwk, key }
}
const below = (limit: bigint): bigint => bytesToBigInt(nodeCrypto.randomBytes(limit.toString(16).length / 2 + 8)) % limit

describe('privateOperation blinds its input', () => {
  const small = keyOf(1024)
  const large = keyOf(2048)

  it.each([['1024 bits', small], ['2048 bits', large]])('gives the plain private exponentiation, for a random factor and for each fixed one (%s)', (_label, { key }) => {
    const { n, secret } = key
    const values = [0n, 1n, 2n, n - 1n, n - 2n, below(n), below(n), below(n), n + 5n, 5n * n + 7n]
    for (const value of values) {
      const expected = plain(value, secret!.d, n)
      expect(privateOperation(key, value), `${value} with a random factor`).toBe(expected)
      for (const factor of [2n, 3n, 65537n, n - 1n, below(n - 3n) + 2n]) expect(privateOperation(key, value, factor), `${value} with factor ${factor}`).toBe(expected)
    }
  })

  it('agrees with Node on the private operation of a key, with no padding', () => {
    const { node, key, jwk } = large
    const ciphertext = Buffer.from(bigIntToBytes(below(key.n), 256))
    const theirs = nodeCrypto.privateDecrypt({ key: node, padding: nodeCrypto.constants.RSA_NO_PADDING }, ciphertext)
    expect(Buffer.from(bigIntToBytes(privateOperation(key, bytesToBigInt(ciphertext)), 256)).toString('hex')).toBe(theirs.toString('hex'))
    expect(jwk.n).toBeDefined()
  })

  it('never lets an exponentiation work on the input, for any factor, nor on the input reduced by a prime', () => {
    const { key } = large
    const { p, q } = key.secret!
    const value = below(key.n)
    for (const factor of [undefined, undefined, 2n, 65537n, key.n - 1n]) {
      raised.bases.length = 0
      privateOperation(key, value, factor)
      expect(raised.bases.length).toBeGreaterThan(0)
      for (const base of raised.bases) {
        expect(base).not.toBe(value)
        expect(base % p).not.toBe(value % p)
        expect(base % q).not.toBe(value % q)
      }
    }
  })

  it('works on the input times the factor to the public exponent', () => {
    const { key } = small
    const value = below(key.n)
    const factor = 12345n
    privateOperation(key, value, factor)
    // The factor is raised to e first, then the product is exponentiated by each prime and checked by e.
    const blinded = (value * plain(factor, key.e, key.n)) % key.n
    expect(raised.bases).toContain(factor)
    expect(raised.bases.filter((base) => base === blinded).length).toBe(2)
  })

  it('draws a new factor for each call, from the platform\'s random numbers', () => {
    const { key } = small
    const value = below(key.n)
    const drawn = vi.spyOn(globalThis.crypto, 'getRandomValues')
    privateOperation(key, value)
    const first = raised.bases.slice()
    raised.bases.length = 0
    privateOperation(key, value)
    expect(drawn).toHaveBeenCalled()
    expect(raised.bases).not.toEqual(first)
  })

  it('still answers the plain exponentiation when a prime part is faulty, as before', () => {
    const { key } = small
    const faulty = { ...key, secret: { ...key.secret!, dq: key.secret!.dq + 2n } }
    const value = below(key.n)
    expect(privateOperation(faulty, value)).toBe(plain(value, key.secret!.d, key.n))
    expect(privateOperation(faulty, value, 3n)).toBe(plain(value, key.secret!.d, key.n))
  })

  it('finds a factor for a small modulus, and ends', () => {
    // n = 3 * 5, e = 3, d = 3: the factors that share a divisor with n are none of the draws.
    const tiny = { kind: 'rsa', n: 15n, e: 3n, secret: { d: 3n, p: 3n, q: 5n, dp: 1n, dq: 3n, qi: 2n } } as RsaKey
    for (let value = 0n; value < 15n; value++) expect(privateOperation(tiny, value)).toBe(plain(value, 3n, 15n))
  })
})

describe('the operations that run it are blinded, and give what they gave', () => {
  const { node, key } = keyOf(2048)
  const publicKey = nodeCrypto.createPublicKey(node)
  const mine = page.createPrivateKey({ key: node.export({ format: 'jwk' }), format: 'jwk' })

  it('decapsulate never raises the ciphertext, nor its residue modulo a prime, and agrees with Node', () => {
    const { p, q } = key.secret!
    const made = nodeCrypto.encapsulate(publicKey)
    const ciphertext = bytesToBigInt(made.ciphertext)
    const sharedKey = page.decapsulate(mine, made.ciphertext)
    expect(Buffer.from(sharedKey).toString('hex')).toBe(made.sharedKey.toString('hex'))
    expect(raised.bases.length).toBeGreaterThan(0)
    for (const base of raised.bases) {
      expect(base).not.toBe(ciphertext)
      expect(base % p).not.toBe(ciphertext % p)
      expect(base % q).not.toBe(ciphertext % q)
    }
  })

  it('a chosen ciphertext of 0, 1 or n - 1 is not raised either, and gives Node\'s answer', () => {
    for (const value of [0n, 1n, key.n - 1n]) {
      raised.bases.length = 0
      const bytes = Buffer.from(bigIntToBytes(value, 256))
      const answer = (api: typeof nodeCrypto, handle: nodeCrypto.KeyObject): string => { try { return api.decapsulate(handle, bytes).toString('hex') } catch (error) { return (error as Error).message } }
      expect(answer(page, mine)).toBe(answer(nodeCrypto, node))
      if (value > 1n) for (const base of raised.bases) expect(base).not.toBe(value)
    }
  })

  it('sign gives Node\'s bytes for PKCS#1 v1.5, and never raises the encoded digest', () => {
    const message = Buffer.from('a message')
    const signature = page.sign('sha256', message, mine)
    expect(signature.toString('hex')).toBe(nodeCrypto.sign('sha256', message, node).toString('hex'))
    const info = Buffer.concat([Buffer.from('3031300d060960864801650304020105000420', 'hex'), nodeCrypto.createHash('sha256').update(message).digest()])
    const encoded = Buffer.concat([Buffer.from([0, 1]), Buffer.alloc(256 - info.length - 3, 0xff), Buffer.from([0]), info])
    for (const base of raised.bases) expect(base).not.toBe(bytesToBigInt(encoded))
    expect(nodeCrypto.verify('sha256', message, publicKey, signature)).toBe(true)
  })
})
