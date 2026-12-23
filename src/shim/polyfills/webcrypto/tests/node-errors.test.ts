// What `crypto.subtle` of the shim rejects with, beside Node: with the platform rejecting as Chromium does, which
// the tests' own platform does not, and on what the shim itself must refuse.

import { createHmac as nodeCreateHmac, createPrivateKey as nodePrivateKey, createPublicKey as nodePublicKey, createSecretKey as nodeSecretKey, generateKeyPairSync, privateDecrypt as nodePrivateDecrypt, publicEncrypt as nodePublicEncrypt, sign as nodeSign, verify as nodeVerify, webcrypto as node, KeyObject as NodeKeyObject } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from '../../crypto-hash-stream.js'
import { privateDecrypt, publicEncrypt } from '../../crypto-rsa-crypt.js'
import { createPrivateKey, createPublicKey, createSecretKey, KeyObject } from '../../crypto-key-object.js'
import { sign, verify } from '../../crypto-sign-oneshot.js'
import { subtle } from '../index.js'

type Subtle = any // eslint-disable-line @typescript-eslint/no-explicit-any
const shim = subtle as Subtle
const real = node.subtle as Subtle

const data = Uint8Array.from({ length: 24 }, (_, at) => at + 1)
const hex = (value: unknown): unknown => value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? Buffer.from(value as ArrayBuffer).toString('hex') : value

async function outcome (run: () => unknown): Promise<unknown> {
  try {
    return { value: hex(await run()) }
  } catch (error) {
    const { name, message, code, cause } = error as { name: string, message: string, code?: unknown, cause?: { code?: string } }
    return { name, message, code: typeof code === 'string' ? code : undefined, cause: cause?.code }
  }
}

async function beside (run: (subtle: Subtle) => Promise<unknown>): Promise<void> {
  expect(await outcome(async () => await run(shim))).toEqual(await outcome(async () => await run(real)))
}

afterEach(() => { vi.restoreAllMocks() })

const aes = async (s: Subtle, name: string, usages = ['encrypt', 'decrypt']): Promise<CryptoKey> => await s.importKey('raw', new Uint8Array(32), name, true, usages)

/** `run` beside Node, the platform's `method` rejecting under the shim as Chromium's does: `[name, message]`. */
async function asChromium (method: keyof SubtleCrypto, [name, message]: readonly [string, string], run: (s: Subtle) => Promise<unknown>): Promise<void> {
  const nodes = await outcome(async () => await run(real))
  const spy = vi.spyOn(globalThis.crypto.subtle, method as 'decrypt').mockRejectedValue(new DOMException(message, name))
  expect(await outcome(async () => await run(shim)), `${method}: ${message}`).toEqual(nodes)
  spy.mockRestore()
}

const EMPTY = ['OperationError', ''] as const
const BAD_DATA = ['DataError', ''] as const
const BAD_USAGE = ['SyntaxError', 'Cannot create a key using the specified key usages.'] as const
const iv = new Uint8Array(12)

describe('the platform\'s rejections, worded as Node words them', () => {
  it('encrypt and decrypt', async () => {
    await asChromium('decrypt', EMPTY, async (s) => await s.decrypt({ name: 'AES-GCM', iv }, await aes(s, 'AES-GCM'), new Uint8Array(32)))
    await asChromium('decrypt', ['OperationError', 'The provided data is too small'], async (s) => await s.decrypt({ name: 'AES-GCM', iv }, await aes(s, 'AES-GCM'), data.slice(0, 3)))
    await asChromium('encrypt', ['DataError', 'The input is too large for the counter length.'], async (s) => await s.encrypt({ name: 'AES-CTR', counter: new Uint8Array(16), length: 1 }, await aes(s, 'AES-CTR'), new Uint8Array(64)))
    await asChromium('decrypt', EMPTY, async (s) => await s.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, await aes(s, 'AES-CBC'), data.slice(0, 3)))
  })

  it('importKey of a secret key', async () => {
    const imports = async (message: string, format: string, key: unknown): Promise<void> => {
      await asChromium('importKey', ['DataError', message], async (s) => await s.importKey(format, key, 'AES-GCM', true, ['encrypt']))
    }
    const k = 'A'.repeat(43)
    await imports('AES key data must be 128 or 256 bits', 'raw', data.slice(0, 5))
    await imports('The required JWK member "k" was missing', 'jwk', { kty: 'oct' })
    await imports('The required JWK member "kty" was missing', 'jwk', { k })
    await imports('The JWK "kty" member was not "oct"', 'jwk', { kty: 'RSA', k })
    await imports('The JWK "alg" member was inconsistent with that specified by the Web Crypto call', 'jwk', { kty: 'oct', k, alg: 'A128XX' })
    await imports('The "ext" member of the JWK dictionary is inconsistent what that specified by the Web Crypto call', 'jwk', { kty: 'oct', k, ext: false })
    await imports('The JWK "key_ops" member was inconsistent with that specified by the Web Crypto call. The JWK usage must be a superset of those requested', 'jwk', { kty: 'oct', k, key_ops: ['sign'] })
    await imports('The JWK "use" member was inconsistent with that specified by the Web Crypto call. The JWK usage must be a superset of those requested', 'jwk', { kty: 'oct', k, use: 'sig' })
    await asChromium('importKey', ['DataError', 'HMAC key data must not be empty'], async (s) => await s.importKey('raw', new Uint8Array(0), { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']))
    await asChromium('importKey', BAD_USAGE, async (s) => await s.importKey('raw', data.slice(0, 16), 'AES-GCM', true, ['sign']))
    await asChromium('importKey', BAD_USAGE, async (s) => await s.importKey('raw', data, { name: 'HMAC', hash: 'SHA-256' }, true, ['encrypt']))
    await asChromium('importKey', ['SyntaxError', 'Usages cannot be empty when creating a key.'], async (s) => await s.importKey('raw', data.slice(0, 16), 'AES-GCM', true, []))
  })

  it('importKey of an asymmetric key', async () => {
    const ecdsa = { name: 'ECDSA', namedCurve: 'P-256' }
    const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' })
    await asChromium('importKey', BAD_DATA, async (s) => await s.importKey('spki', new Uint8Array(5), ecdsa, true, ['verify']))
    await asChromium('importKey', BAD_DATA, async (s) => await s.importKey('spki', other, ecdsa, true, ['verify']))
    await asChromium('importKey', BAD_DATA, async (s) => await s.importKey('pkcs8', new Uint8Array(5), ecdsa, true, ['sign']))
    await asChromium('importKey', BAD_DATA, async (s) => await s.importKey('raw', new Uint8Array(65).fill(4), ecdsa, true, ['verify']))
    await asChromium('importKey', ['DataError', 'X25519 key data must be 256 bits'], async (s) => await s.importKey('raw', data.slice(0, 5), 'X25519', true, []))
    await asChromium('importKey', BAD_USAGE, async (s) => await s.importKey('raw', new Uint8Array(65).fill(4), ecdsa, true, ['deriveBits']))
  })

  it('generateKey, deriveBits, wrapKey and unwrapKey', async () => {
    await asChromium('generateKey', BAD_USAGE, async (s) => await s.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['encrypt']))
    await asChromium('generateKey', ['OperationError', 'The modulus length must be a multiple of 8 bits and >= 256 and <= 8192'], async (s) => await s.generateKey({ name: 'RSA-PSS', hash: 'SHA-256', modulusLength: 100, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign']))
    const hkdf = async (s: Subtle): Promise<CryptoKey> => await s.importKey('raw', data, 'HKDF', false, ['deriveBits'])
    const params = { name: 'HKDF', hash: 'SHA-256', salt: data, info: data }
    await asChromium('deriveBits', ['OperationError', 'No length was specified for the HKDF Derive Bits operation.'], async (s) => await s.deriveBits(params, await hkdf(s), null))
    await asChromium('deriveBits', ['OperationError', 'The length provided for HKDF is not a multiple of 8 bits.'], async (s) => await s.deriveBits(params, await hkdf(s), 7))
    await asChromium('deriveBits', ['OperationError', 'The length provided for HKDF is too large.'], async (s) => await s.deriveBits(params, await hkdf(s), 8 * 20000))
    const kw = async (s: Subtle): Promise<CryptoKey> => await aes(s, 'AES-KW', ['wrapKey', 'unwrapKey'])
    await asChromium('wrapKey', ['DataError', 'The AES-KW input data length is invalid: not a multiple of 8 bytes'], async (s) => await s.wrapKey('raw', await s.importKey('raw', data.slice(0, 20), { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']), await kw(s), 'AES-KW'))
    await asChromium('unwrapKey', EMPTY, async (s) => await s.unwrapKey('raw', data, await kw(s), 'AES-KW', 'AES-GCM', true, ['encrypt']))
  })

  it('sign, and a salt Chromium answers false for', async () => {
    const pair = async (s: Subtle): Promise<CryptoKeyPair> => await s.generateKey({ name: 'RSA-PSS', hash: 'SHA-256', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]) }, false, ['sign', 'verify'])
    await asChromium('sign', EMPTY, async (s) => await s.sign({ name: 'RSA-PSS', saltLength: 95 }, (await pair(s)).privateKey, data))
    const nodes = await outcome(async () => await real.verify({ name: 'RSA-PSS', saltLength: 500 }, (await pair(real)).publicKey, new Uint8Array(128), data))
    const key = (await pair(shim)).publicKey
    vi.spyOn(globalThis.crypto.subtle, 'verify').mockResolvedValue(false)
    expect(await outcome(async () => await shim.verify({ name: 'RSA-PSS', saltLength: 500 }, key, new Uint8Array(128), data))).toEqual(nodes)
  })
})

describe('a GCM IV', () => {
  it('under 12 bytes or over 128 is refused before either engine', async () => {
    for (const size of [16, 24, 32]) {
      for (const length of [0, 1, 8, 11, 129]) {
        const run = async (s: Subtle): Promise<unknown> => await s.encrypt({ name: 'AES-GCM', iv: new Uint8Array(length) }, await s.importKey('raw', new Uint8Array(size), 'AES-GCM', false, ['encrypt']), data)
        const nodes = await outcome(async () => await run(real))
        const platform = vi.spyOn(globalThis.crypto.subtle, 'encrypt')
        expect(await outcome(async () => await run(shim)), `${size} ${length}`).toEqual(nodes)
        // `run(shim)` is the only call on the shim; the platform of the tests is Node's own `subtle`.
        expect(platform).not.toHaveBeenCalled()
        platform.mockRestore()
      }
    }
  })
})

describe('lengths and limits', () => {
  const bits = async (s: Subtle, name: string): Promise<CryptoKey> => await s.importKey('raw', data, name, false, ['deriveBits', 'deriveKey'])

  it('HKDF info up to 1024 bytes and a KMAC customization up to 512', async () => {
    for (const hash of ['SHA-256', 'SHA3-256']) {
      for (const length of [1024, 1025]) await beside(async (s) => await s.deriveBits({ name: 'HKDF', hash, salt: data, info: new Uint8Array(length) }, await bits(s, 'HKDF'), 128))
    }
    for (const length of [512, 513]) await beside(async (s) => await s.sign({ name: 'KMAC128', length: 128, customization: new Uint8Array(length) }, await s.importKey('raw-secret', data, 'KMAC128', false, ['sign']), data))
  })

  it('deriveKey from a KDF into a KDF key', async () => {
    for (const source of ['HKDF', 'PBKDF2']) {
      const params = { name: source, hash: 'SHA-256', salt: data, info: data, iterations: 1 }
      for (const target of ['HKDF', 'PBKDF2']) await beside(async (s) => await s.deriveKey(params, await bits(s, source), target, false, ['deriveBits']))
    }
  })

  it('toCryptoKey of an HMAC key of another length', async () => {
    for (const hash of ['SHA-256', 'SHA3-256']) {
      for (const length of [8, 192, 264]) {
        const run = (make: Subtle): unknown => make(Buffer.from(data)).toCryptoKey({ name: 'HMAC', hash, length }, false, ['sign']).algorithm.length
        expect(await outcome(() => run(createSecretKey))).toEqual(await outcome(() => run(nodeSecretKey)))
      }
    }
  })

  it('a signature context over 255 bytes has a cause', async () => {
    for (const name of ['Ed448', 'ML-DSA-44']) {
      await beside(async (s) => await s.sign({ name, context: new Uint8Array(256) }, (await s.generateKey(name, false, ['sign', 'verify'])).privateKey, data))
    }
  })

  it('a JWK with no key bytes has a cause', async () => {
    for (const name of ['AES-OCB', 'ChaCha20-Poly1305']) await beside(async (s) => await s.importKey('jwk', { kty: 'oct' }, name, true, ['encrypt']))
  })
})

describe('keys as Node reads them', () => {
  it('createHmac takes a secret CryptoKey this subtle made, and no public one', async () => {
    const run = async (s: Subtle, make: Subtle): Promise<unknown> => make('sha256', await s.importKey('raw', data, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])).update(data).digest('hex')
    expect(await run(shim, createHmac)).toBe(await run(real, nodeCreateHmac))
    const open = async (s: Subtle, make: Subtle): Promise<unknown> => await outcome(async () => make('sha256', (await s.generateKey('Ed25519', false, ['sign', 'verify'])).publicKey))
    expect(await open(shim, createHmac)).toEqual(await open(real, nodeCreateHmac))
  })

  it('an RSA key too small for SHA3-512 verifies nothing', async () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 512 })
    const spki = publicKey.export({ format: 'der', type: 'spki' })
    await beside(async (s) => await s.verify('RSASSA-PKCS1-v1_5', await s.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA3-512' }, true, ['verify']), new Uint8Array(64), data))
  })

  it('a compressed EC point', async () => {
    const der = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'der', type: 'spki' })
    const point = der.subarray(-65)
    const compressed = Buffer.concat([Buffer.from([2 + (point[64]! & 1)]), point.subarray(1, 33)])
    for (const [s, from] of [[shim, KeyObject], [real, NodeKeyObject]] as Array<[Subtle, Subtle]>) {
      const key = await s.importKey('raw', compressed, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify'])
      expect(Buffer.from(from.from(key).export({ format: 'der', type: 'spki' }))).toEqual(der)
    }
  })

  it('bytes after an SPKI or a PKCS#8 key', async () => {
    for (const [type, name] of [['ed448', 'Ed448'], ['ed25519', 'Ed25519'], ['ml-dsa-44', 'ML-DSA-44'], ['ec', 'ECDSA'], ['rsa', 'RSASSA-PKCS1-v1_5']] as const) {
      const pair = generateKeyPairSync(type as 'rsa', { modulusLength: 2048, namedCurve: 'P-256' } as never) as unknown as { publicKey: NodeKeyObject, privateKey: NodeKeyObject }
      const algorithm = { name, namedCurve: 'P-256', hash: 'SHA3-256' }
      for (const [format, key, use] of [['spki', pair.publicKey, 'verify'], ['pkcs8', pair.privateKey, 'sign']] as const) {
        const long = Buffer.concat([key.export({ format: 'der', type: format as 'spki' }) as Buffer, Buffer.from([1, 2, 3])])
        await beside(async (s) => (await s.importKey(format, long, algorithm, true, [use])).type)
      }
    }
  })
})

describe('the new key types where Node has an OpenSSL error', () => {
  it('publicEncrypt, privateDecrypt and a SHAKE signature', async () => {
    for (const type of ['x448', 'ed448', 'ml-kem-768', 'ml-dsa-44', 'x25519', 'ec', 'rsa']) {
      const pair = generateKeyPairSync(type as 'rsa', { modulusLength: 2048, namedCurve: 'P-256' } as never) as unknown as { publicKey: NodeKeyObject, privateKey: NodeKeyObject }
      const publicPem = pair.publicKey.export({ format: 'pem', type: 'spki' }) as string
      const privatePem = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
      const ours = { open: createPublicKey(publicPem) as Subtle, shut: createPrivateKey(privatePem) as Subtle }
      const nodes = { open: nodePublicKey(publicPem), shut: nodePrivateKey(privatePem) }
      if (type !== 'rsa') {
        expect(await outcome(() => (publicEncrypt as Subtle)(ours.open, data)), type).toEqual(await outcome(() => nodePublicEncrypt(nodes.open, data)))
        expect(await outcome(() => (privateDecrypt as Subtle)(ours.shut, data)), type).toEqual(await outcome(() => nodePrivateDecrypt(nodes.shut, data)))
      }
      expect(await outcome(() => sign('shake256', data, ours.shut)), type).toEqual(await outcome(() => nodeSign('shake256', data, nodes.shut)))
      expect(await outcome(() => verify('shake256', data, ours.open, data)), type).toEqual(await outcome(() => nodeVerify('shake256', data, nodes.open, data)))
    }
  })

  it('a context given to a key that takes none', async () => {
    for (const type of ['x448', 'ml-kem-768']) {
      const pem = generateKeyPairSync(type as 'x448').privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
      expect(await outcome(() => sign(null, data, { key: createPrivateKey(pem), context: data }))).toEqual(await outcome(() => nodeSign(null, data, { key: nodePrivateKey(pem), context: data } as never)))
    }
  })
})
