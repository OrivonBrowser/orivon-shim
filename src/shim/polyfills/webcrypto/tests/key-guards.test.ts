// What `crypto.subtle` of the shim refuses whatever a script did to a key, a MAC length or a crafted RSA key.

import { webcrypto as node } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeyObject } from '../../crypto-key-object.js'
import { subtle } from '../index.js'
import { openOaep } from '../rsa-sha3.js'

// OpenSSL's raw RSA, recorded: its private operation is the one that blinds.
const rsa = vi.hoisted(() => ({ runs: [] as boolean[] }))
vi.mock('../../../crypto-engine/keys-pkey.js', async (original) => {
  const actual = await original<typeof import('../../../crypto-engine/keys-pkey.js')>()
  return { ...actual, rsaRaw: (...args: Parameters<typeof actual.rsaRaw>) => { rsa.runs.push(args[1]); return actual.rsaRaw(...args) } }
})

type Subtle = any // eslint-disable-line @typescript-eslint/no-explicit-any
const shim = subtle as Subtle
const real = node.subtle as Subtle

const data = Uint8Array.from({ length: 24 }, (_, at) => at + 1)
const named = async (run: () => Promise<unknown>): Promise<string> => await run().then(() => 'resolved', (error: Error) => error.name)
// orivon:locked-global -- a member forged on a test's own CryptoKey
const forge = (key: CryptoKey, member: string, value: unknown): void => { Object.defineProperty(key, member, { value, configurable: true }) }

afterEach(() => { vi.restoreAllMocks() })

describe('a redefined `extractable` exports nothing', () => {
  it('neither by exportKey nor by wrapKey', async () => {
    const wrapper = await shim.generateKey({ name: 'AES-KW', length: 256 }, false, ['wrapKey'])
    const keys: Array<[string, CryptoKey]> = [
      ['raw-secret', await shim.importKey('raw-secret', data, 'AES-GCM', false, ['encrypt'])],
      ['raw-secret', await shim.importKey('raw-secret', new Uint8Array(32), 'ChaCha20-Poly1305', false, ['encrypt'])],
      ['raw-secret', await shim.importKey('raw-secret', new Uint8Array(32), 'KMAC256', false, ['sign'])],
      ['raw-seed', (await shim.generateKey('ML-DSA-44', false, ['sign'])).privateKey],
      ['raw-seed', (await shim.generateKey('ML-KEM-512', false, ['decapsulateBits'])).privateKey],
      ['pkcs8', (await shim.generateKey('Ed448', false, ['sign'])).privateKey]
    ]
    for (const [format, key] of keys) {
      forge(key, 'extractable', true)
      expect(await named(async () => await shim.exportKey(format, key)), key.algorithm.name).toBe('InvalidAccessException')
      if (format === 'raw-secret') expect(await named(async () => await shim.wrapKey(format, key, wrapper, 'AES-KW')), key.algorithm.name).toBe('InvalidAccessException')
    }
  })
})

describe('a pushed or redefined usage gives no use', () => {
  const pushed = (key: CryptoKey, usage: string): void => { (key.usages as string[]).push(usage) }
  const redefined = (key: CryptoKey, usage: string): void => { forge(key, 'usages', [usage]) }

  for (const [label, change] of [['pushed', pushed], ['redefined', redefined]] as const) {
    it(`${label}: decrypt and unwrapKey`, async () => {
      for (const bits of [192, 256]) {
        const key = await shim.importKey('raw-secret', new Uint8Array(bits / 8), 'AES-GCM', false, ['encrypt'])
        const iv = new Uint8Array(12)
        const sealed = await shim.encrypt({ name: 'AES-GCM', iv }, key, data)
        change(key, 'decrypt')
        expect(await named(async () => await shim.decrypt({ name: 'AES-GCM', iv }, key, sealed))).toBe('InvalidAccessError')
        change(key, 'unwrapKey')
        expect(await named(async () => await shim.unwrapKey('raw', sealed, key, { name: 'AES-GCM', iv }, 'AES-GCM', true, ['encrypt']))).toBe('InvalidAccessError')
      }
    })

    it(`${label}: the SHA-3 derivations of a platform key`, async () => {
      for (const name of ['HKDF', 'PBKDF2']) {
        const key = await shim.importKey('raw', data, name, false, ['deriveKey'])
        change(key, 'deriveBits')
        const params = { name, hash: 'SHA3-256', salt: data, info: data, iterations: 1 }
        expect(await named(async () => await shim.deriveBits(params, key, 128))).toBe('InvalidAccessError')
      }
    })

    it(`${label}: verify and encapsulate`, async () => {
      const mac = await shim.generateKey('KMAC128', false, ['sign'])
      change(mac, 'verify')
      expect(await named(async () => await shim.verify({ name: 'KMAC128', length: 128 }, mac, data, data))).toBe('InvalidAccessError')
      const kem = await shim.generateKey('ML-KEM-512', false, ['encapsulateKey', 'decapsulateKey'])
      change(kem.publicKey, 'encapsulateBits')
      expect(await named(async () => await shim.encapsulateBits('ML-KEM-512', kem.publicKey))).toBe('InvalidAccessError')
    })
  }

  it('a redefined type makes no other KeyObject, and no private key a public one', async () => {
    const pair = await shim.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    forge(pair.publicKey, 'type', 'private')
    expect((KeyObject as Subtle).from(pair.publicKey).type).toBe('public')
    forge(pair.privateKey, 'type', 'public')
    expect(await named(async () => await shim.deriveBits({ name: 'ECDH', public: pair.privateKey }, pair.privateKey, 128))).toBe('InvalidAccessError')
  })

  it('a changed `algorithm` object changes no key', async () => {
    const pair = await shim.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
    Object.assign(pair.privateKey.algorithm, { namedCurve: 'P-521' })
    const signature = await shim.sign({ name: 'ECDSA', hash: 'SHA3-256' }, pair.privateKey, data)
    expect(signature.byteLength).toBe(64)
    const rsa = await shim.generateKey({ name: 'RSA-PSS', hash: 'SHA3-256', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify'])
    rsa.privateKey.algorithm.publicExponent[0] = 3
    expect((await shim.getPublicKey(rsa.privateKey, ['verify'])).algorithm.publicExponent[0]).toBe(1)
  })
})

describe('KMAC verify of an empty signature', () => {
  it('is false at length 0, as in Node, and sign gives no bytes', async () => {
    for (const name of ['KMAC128', 'KMAC256']) {
      for (const side of [shim, real]) {
        const key = await side.generateKey(name, false, ['sign', 'verify'])
        expect(await side.verify({ name, length: 0 }, key, new Uint8Array(0), data)).toBe(false)
        expect((await side.sign({ name, length: 0 }, key, data)).byteLength).toBe(0)
      }
    }
  })
})

describe('RSA with SHA-3', () => {
  const generate = async (name: string, usages: string[]): Promise<CryptoKeyPair> => await shim.generateKey({ name, hash: 'SHA3-256', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]) }, false, usages)

  it('runs its private operation in OpenSSL, which blinds it', async () => {
    const oaep = await generate('RSA-OAEP', ['encrypt', 'decrypt'])
    const pss = await generate('RSA-PSS', ['sign', 'verify'])
    const sealed = await shim.encrypt('RSA-OAEP', oaep.publicKey, data)
    rsa.runs.length = 0
    expect(new Uint8Array(await shim.decrypt('RSA-OAEP', oaep.privateKey, sealed))).toEqual(data)
    expect(rsa.runs).toEqual([true])
    rsa.runs.length = 0
    await shim.sign({ name: 'RSA-PSS', saltLength: 0 }, pss.privateKey, data)
    expect(rsa.runs).toEqual([true])
  })

  it('runs no public operation on a key OpenSSL runs none with', async () => {
    const url = (bytes: Buffer): string => bytes.toString('base64url')
    const jwk = { kty: 'RSA', n: url(Buffer.alloc(512, 0xff)), e: url(Buffer.concat([Buffer.from([1]), Buffer.alloc(11), Buffer.from([1])])) }
    const hash = 'SHA3-256'
    const oaep = await shim.importKey('jwk', jwk, { name: 'RSA-OAEP', hash }, true, ['encrypt'])
    expect(await named(async () => await shim.encrypt('RSA-OAEP', oaep, data))).toBe('OperationError')
    const pkcs = await shim.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash }, true, ['verify'])
    expect(await shim.verify('RSASSA-PKCS1-v1_5', pkcs, new Uint8Array(512).fill(1), data)).toBe(false)
  })

  it('opens an OAEP block only when all of its padding is right', () => {
    const label = Uint8Array.from([5, 6, 7, 8])
    const block = (...rest: number[]): Uint8Array => Uint8Array.from([...label, ...rest])
    expect(openOaep(0, block(0, 0, 1, 9, 9), label)).toEqual(Uint8Array.from([9, 9]))
    expect(openOaep(0, block(1), label)).toEqual(new Uint8Array(0))
    expect(openOaep(0, block(1, 0, 1), label)).toEqual(Uint8Array.from([0, 1]))
    const wrong: Array<[number, Uint8Array]> = [[1, block(1, 9)], [0, block(0, 0, 0)], [0, block(0, 2, 1, 9)], [0, Uint8Array.from([5, 6, 7, 0, 1, 9])]]
    for (const [first, db] of wrong) expect(() => openOaep(first, db, label)).toThrow('The operation failed for an operation-specific reason')
  })
})
