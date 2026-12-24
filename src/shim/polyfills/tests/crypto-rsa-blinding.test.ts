// The RSA private operation is OpenSSL's, which blinds it: `decapsulate` runs it on a ciphertext the caller chooses, and
// a signature runs it on an encoded digest. No clock is read.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'

const page = (await import('../crypto.js')) as unknown as typeof nodeCrypto
const { asymmetricKeyOf, createPrivateKey } = await import('../crypto-key-object.js')
const { privateOperation } = await import('../crypto-rsa-signature.js')
const { bigIntToBytes, bytesToBigInt } = await import('../crypto-asn1.js')
type RsaKey = Extract<ReturnType<typeof asymmetricKeyOf>['key'], { kind: 'rsa' }>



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

describe('privateOperation is OpenSSL\'s', () => {
  const small = keyOf(1024)
  const large = keyOf(2048)

  it.each([['1024 bits', small], ['2048 bits', large]])('gives the plain private exponentiation (%s)', (_label, { key }) => {
    const { n, secret } = key
    for (const value of [0n, 1n, 2n, n - 1n, n - 2n, below(n), below(n), below(n)]) expect(privateOperation(key, value), String(value)).toBe(plain(value, secret!.d, n))
  })

  it('agrees with Node on the private operation of a key, with no padding', () => {
    const { node, key } = large
    const ciphertext = Buffer.from(bigIntToBytes(below(key.n), 256))
    const theirs = nodeCrypto.privateDecrypt({ key: node, padding: nodeCrypto.constants.RSA_NO_PADDING }, ciphertext)
    expect(Buffer.from(bigIntToBytes(privateOperation(key, bytesToBigInt(ciphertext)), 256)).toString('hex')).toBe(theirs.toString('hex'))
  })

  it('still answers the plain exponentiation when a prime part is faulty', () => {
    const { key } = small
    const faulty = { ...key, secret: { ...key.secret!, dq: key.secret!.dq + 2n } }
    const value = below(key.n)
    expect(privateOperation(faulty, value)).toBe(plain(value, key.secret!.d, key.n))
  })
})

describe('the operations that run it give Node\'s answers', () => {
  const { node, key } = keyOf(2048)
  const publicKey = nodeCrypto.createPublicKey(node)
  const mine = page.createPrivateKey({ key: node.export({ format: 'jwk' }), format: 'jwk' })

  it('decapsulate', () => {
    const made = nodeCrypto.encapsulate(publicKey)
    expect(Buffer.from(page.decapsulate(mine, made.ciphertext)).toString('hex')).toBe(made.sharedKey.toString('hex'))
  })

  it('a chosen ciphertext of 0, 1 or n - 1', () => {
    for (const value of [0n, 1n, key.n - 1n]) {
      const bytes = Buffer.from(bigIntToBytes(value, 256))
      const answer = (api: typeof nodeCrypto, handle: nodeCrypto.KeyObject): string => { try { return api.decapsulate(handle, bytes).toString('hex') } catch (error) { return (error as Error).message } }
      expect(answer(page, mine)).toBe(answer(nodeCrypto, node))
    }
  })

  it('sign gives Node\'s bytes for PKCS#1 v1.5', () => {
    const message = Buffer.from('a message')
    expect(page.sign('sha256', message, mine).toString('hex')).toBe(nodeCrypto.sign('sha256', message, node).toString('hex'))
  })
})
