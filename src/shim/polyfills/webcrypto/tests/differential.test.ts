// `crypto.subtle` of the shim beside Node's: the same calls on both, the same answer or the same error.

import { createPrivateKey as nodeCreatePrivateKey, createPublicKey as nodeCreatePublicKey, createSecretKey as nodeCreateSecretKey, KeyObject as NodeKeyObject, webcrypto as node } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createPrivateKey, createPublicKey, createSecretKey, KeyObject } from '../../crypto-key-object.js'
import { types } from '../../util.js'
import { subtle } from '../index.js'

type Subtle = any // eslint-disable-line @typescript-eslint/no-explicit-any
const shim = subtle as Subtle
const real = node.subtle as Subtle

const bytes = (length: number, from = 1): Uint8Array => Uint8Array.from({ length }, (_, at) => (at + from) & 0xff)
const show = (value: unknown): unknown => {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return Buffer.from(value as ArrayBuffer).toString('hex')
  if (typeof CryptoKey !== 'undefined' && value instanceof CryptoKey) return { type: value.type, extractable: value.extractable, algorithm: value.algorithm, usages: value.usages }
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, show(member)]))
  return value
}

async function outcome (run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { value: show(await run()) }
  } catch (error) {
    const { name, message, code } = error as { name: string, message: string, code?: unknown }
    return { error: name, message, code: typeof code === 'string' ? code : undefined }
  }
}

async function beside (run: (subtle: Subtle) => Promise<unknown>): Promise<void> {
  expect(await outcome(async () => await run(shim))).toEqual(await outcome(async () => await run(real)))
}

const data = bytes(40, 7)

describe('digests computed here', () => {
  for (const name of ['SHA3-256', 'SHA3-384', 'SHA3-512', 'sha3-256', 'SHA-256']) {
    it(name, async () => { await beside(async (s) => await s.digest(name, data)) })
  }
  for (const name of ['cSHAKE128', 'cSHAKE256']) {
    it(name, async () => {
      for (const length of [0, 8, 256, 1600]) await beside(async (s) => await s.digest({ name, length }, data))
      await beside(async (s) => await s.digest({ name, length: 7 }, data))
      await beside(async (s) => await s.digest(name, data))
      await beside(async (s) => await s.digest({ name, length: 64, customization: bytes(1) }, data))
    })
  }
})

describe('KMAC and HMAC over SHA-3', () => {
  for (const [name, hash] of [['KMAC128', undefined], ['KMAC256', undefined], ['HMAC', 'SHA3-256'], ['HMAC', 'SHA3-512']] as const) {
    const algorithm = { name, ...(hash === undefined ? {} : { hash }) }
    const format = name === 'HMAC' ? 'raw' : 'raw-secret'
    it(`${name} ${hash ?? ''}`, async () => {
      const params = name === 'HMAC' ? algorithm : { name, length: 256, customization: bytes(5) }
      const key = async (s: Subtle): Promise<CryptoKey> => await s.importKey(format, bytes(32), algorithm, true, ['sign', 'verify'])
      await beside(key)
      await beside(async (s) => await s.sign(params, await key(s), data))
      await beside(async (s) => await s.verify(params, await key(s), await s.sign(params, await key(s), data), data))
      await beside(async (s) => await s.verify(params, await key(s), bytes(32), data))
      for (const out of ['jwk', 'raw', 'raw-secret', 'spki']) await beside(async (s) => await s.exportKey(out, await key(s)))
      await beside(async (s) => await s.importKey('jwk', await s.exportKey('jwk', await key(s)), algorithm, true, ['sign']))
      await beside(async (s) => await s.importKey(format, bytes(32), algorithm, true, []))
      await beside(async (s) => await s.importKey(format, bytes(32), algorithm, true, ['encrypt']))
      await beside(async (s) => await s.importKey(format, new Uint8Array(0), algorithm, true, ['sign']))
      await beside(async (s) => await s.importKey(format, bytes(32), { ...algorithm, length: 128 }, true, ['sign']))
      await beside(async (s) => await s.generateKey({ ...algorithm, length: 256 }, true, ['sign']).then((k: CryptoKey) => k.algorithm))
      await beside(async (s) => await s.generateKey(algorithm, true, ['sign']).then((k: CryptoKey) => k.algorithm))
      await beside(async (s) => await s.generateKey(algorithm, true, []))
    })
  }
})

const CIPHERS = [
  ['ChaCha20-Poly1305', 'raw-secret', 32, { iv: bytes(12) }],
  ['AES-OCB', 'raw-secret', 16, { iv: bytes(12) }],
  ['AES-OCB', 'raw-secret', 24, { iv: bytes(15), tagLength: 96 }],
  ['AES-OCB', 'raw-secret', 32, { iv: bytes(7), tagLength: 64 }],
  ['AES-GCM', 'raw', 24, { iv: bytes(12) }],
  ['AES-GCM', 'raw', 24, { iv: bytes(16), tagLength: 96 }],
  ['AES-CBC', 'raw', 24, { iv: bytes(16) }],
  ['AES-CTR', 'raw', 24, { counter: bytes(16, 250), length: 4 }],
  ['AES-CTR', 'raw', 24, { counter: new Uint8Array(16).fill(255), length: 64 }],
  ['AES-GCM', 'raw', 32, { iv: bytes(12) }]
] as const

describe('ciphers', () => {
  for (const [name, format, size, params] of CIPHERS) {
    const algorithm = { name, ...params }
    it(`${name} ${size * 8} ${JSON.stringify(Object.keys(params))}`, async () => {
      const key = async (s: Subtle): Promise<CryptoKey> => await s.importKey(format, bytes(size), name, true, ['encrypt', 'decrypt'])
      await beside(key)
      for (const length of [0, 1, 15, 16, 17, 64, 100]) {
        if (name === 'AES-CTR' && length > 100) continue
        const aad = 'iv' in params && name !== 'AES-CBC' ? { additionalData: bytes(length % 40, 3) } : {}
        await beside(async (s) => await s.encrypt({ ...algorithm, ...aad }, await key(s), bytes(length)))
        await beside(async (s) => await s.decrypt({ ...algorithm, ...aad }, await key(s), await real.encrypt({ ...algorithm, ...aad }, await key(real), bytes(length))))
      }
      await beside(async (s) => await s.decrypt(algorithm, await key(s), bytes(32)))
      await beside(async (s) => await s.decrypt(algorithm, await key(s), bytes(3)))
      for (const out of ['jwk', 'raw', 'raw-secret']) await beside(async (s) => await s.exportKey(out, await key(s)))
      await beside(async (s) => await s.generateKey({ name, length: size * 8 }, false, ['encrypt']))
      await beside(async (s) => await s.importKey(format, bytes(17), name, true, ['encrypt']))
      await beside(async (s) => await s.importKey(format, bytes(size), name, true, ['sign']))
    })
  }

  it('AES-KW with a 192-bit key', async () => {
    const wrapper = async (s: Subtle): Promise<CryptoKey> => await s.importKey('raw', bytes(24), 'AES-KW', false, ['wrapKey', 'unwrapKey'])
    const inner = async (s: Subtle): Promise<CryptoKey> => await s.importKey('raw', bytes(32, 9), 'AES-GCM', true, ['encrypt'])
    await beside(async (s) => await s.wrapKey('raw', await inner(s), await wrapper(s), 'AES-KW'))
    await beside(async (s) => await s.unwrapKey('raw', await real.wrapKey('raw', await inner(real), await wrapper(real), 'AES-KW'), await wrapper(s), 'AES-KW', 'AES-GCM', true, ['encrypt']))
    await beside(async (s) => await s.encrypt('AES-KW', await wrapper(s), bytes(16)))
  })
})

describe('Argon2', () => {
  for (const name of ['Argon2d', 'Argon2i', 'Argon2id']) {
    it(name, async () => {
      const params = { name, nonce: bytes(16), parallelism: 1, memory: 16, passes: 2, secretValue: bytes(8), associatedData: bytes(4) }
      const key = async (s: Subtle): Promise<CryptoKey> => await s.importKey('raw-secret', bytes(20), name, false, ['deriveBits', 'deriveKey'])
      await beside(async (s) => await s.deriveBits(params, await key(s), 256))
      await beside(async (s) => await s.deriveBits(params, await key(s), 16))
      await beside(async (s) => await s.deriveBits(params, await key(s), null))
      await beside(async (s) => await s.deriveBits({ ...params, nonce: bytes(4) }, await key(s), 256))
      await beside(async (s) => await s.deriveBits({ ...params, memory: 4 }, await key(s), 256))
      await beside(async (s) => await s.exportKey('raw-secret', await s.deriveKey(params, await key(s), { name: 'AES-GCM', length: 256 }, true, ['encrypt'])))
      await beside(async (s) => await s.importKey('raw', bytes(20), name, false, ['deriveBits']))
      await beside(async (s) => await s.importKey('raw-secret', bytes(20), name, true, ['deriveBits']))
      await beside(async (s) => await s.exportKey('raw-secret', await key(s)))
    })
  }
})

describe('derivation across both halves', () => {
  const password = async (s: Subtle, name: string, usages: string[]): Promise<CryptoKey> => await s.importKey('raw', bytes(20), name, false, usages)
  for (const hash of ['SHA-256', 'SHA3-256', 'SHA3-512']) {
    it(`HKDF and PBKDF2 with ${hash}`, async () => {
      const hkdf = { name: 'HKDF', hash, salt: bytes(8), info: bytes(3) }
      const pbkdf2 = { name: 'PBKDF2', hash, salt: bytes(16), iterations: 10 }
      for (const params of [hkdf, pbkdf2]) {
        await beside(async (s) => await s.deriveBits(params, await password(s, params.name, ['deriveBits']), 256))
        for (const target of [{ name: 'AES-GCM', length: 192 }, { name: 'ChaCha20-Poly1305' }, { name: 'HMAC', hash: 'SHA-256' }, { name: 'KMAC256' }]) {
          const usages = target.name === 'HMAC' || target.name === 'KMAC256' ? ['sign'] : ['encrypt']
          const format = target.name === 'ChaCha20-Poly1305' || target.name === 'KMAC256' ? 'raw-secret' : 'raw'
          await beside(async (s) => await s.exportKey(format, await s.deriveKey(params, await password(s, params.name, ['deriveKey']), target, true, usages)))
        }
      }
    })
  }

  it('ECDH and X25519 into a key computed here, with a base key that may only deriveKey', async () => {
    for (const curve of [{ name: 'ECDH', namedCurve: 'P-256' }, { name: 'X25519' }]) {
      const mine = await real.generateKey(curve, true, ['deriveKey', 'deriveBits'])
      const theirs = await real.generateKey(curve, true, ['deriveKey', 'deriveBits'])
      const pkcs8 = await real.exportKey('pkcs8', mine.privateKey)
      const spki = await real.exportKey('spki', theirs.publicKey)
      await beside(async (s) => {
        const base = await s.importKey('pkcs8', pkcs8, curve, false, ['deriveKey'])
        const other = await s.importKey('spki', spki, curve, true, [])
        const derived = await s.deriveKey({ name: curve.name, public: other }, base, { name: 'ChaCha20-Poly1305' }, true, ['encrypt'])
        return await s.exportKey('raw-secret', derived)
      })
    }
  })
})

describe('wrapKey and unwrapKey across both halves', () => {
  const PAIRS = [
    ['AES-GCM', 'raw', 32, { iv: bytes(12) }, 'ChaCha20-Poly1305', 'raw-secret', ['encrypt']],
    ['AES-CBC', 'raw', 16, { iv: bytes(16) }, 'KMAC128', 'jwk', ['sign']],
    ['AES-KW', 'raw', 32, {}, 'ChaCha20-Poly1305', 'raw-secret', ['encrypt']],
    ['AES-KW', 'raw', 32, {}, 'AES-OCB', 'jwk', ['encrypt']],
    ['ChaCha20-Poly1305', 'raw-secret', 32, { iv: bytes(12) }, 'AES-GCM', 'raw', ['encrypt']],
    ['AES-OCB', 'raw-secret', 16, { iv: bytes(12) }, 'HMAC', 'jwk', ['sign']]
  ] as const
  for (const [outer, outerFormat, size, params, inner, innerFormat, usages] of PAIRS) {
    it(`${inner} under ${outer}`, async () => {
      const wrapper = async (s: Subtle, allowed = ['wrapKey', 'unwrapKey']): Promise<CryptoKey> => await s.importKey(outerFormat, bytes(size), outer, false, allowed)
      const innerAlgorithm = inner === 'HMAC' ? { name: inner, hash: 'SHA-256' } : inner
      const carried = async (s: Subtle): Promise<CryptoKey> => await s.importKey(inner === 'AES-GCM' || inner === 'HMAC' ? 'raw' : 'raw-secret', bytes(32, 5), innerAlgorithm, true, usages)
      const algorithm = { name: outer, ...params }
      const wrapped = async (s: Subtle): Promise<ArrayBuffer> => await s.wrapKey(innerFormat, await carried(s), await wrapper(s), algorithm)
      await beside(wrapped)
      await beside(async (s) => await s.unwrapKey(innerFormat, await wrapped(real), await wrapper(s), algorithm, innerAlgorithm, true, usages))
      await beside(async (s) => await s.unwrapKey(innerFormat, bytes(48), await wrapper(s), algorithm, innerAlgorithm, true, usages))
      await beside(async (s) => await s.wrapKey(innerFormat, await carried(s), await wrapper(s, ['unwrapKey']), algorithm))
    })
  }
})

describe('argument errors and the shape', () => {
  const calls: ReadonlyArray<readonly [string, (s: Subtle) => Promise<unknown>]> = [
    ['no arguments', async (s) => await s.digest()],
    ['data not bytes', async (s) => await s.digest('SHA-256', 'x')],
    ['unknown algorithm', async (s) => await s.digest('SHA-999', data)],
    ['no name', async (s) => await s.digest({}, data)],
    ['bad format', async (s) => await s.importKey('der', data, 'HKDF', false, [])],
    ['bad usage', async (s) => await s.importKey('raw', data, 'HKDF', false, ['nope'])],
    ['usages not a sequence', async (s) => await s.importKey('raw', data, 'HKDF', false, 3)],
    ['not a key', async (s) => await s.sign('HMAC', {}, data)],
    ['generate HKDF', async (s) => await s.generateKey('HKDF', false, [])],
    ['bad AES length', async (s) => await s.generateKey({ name: 'AES-GCM', length: 100 }, false, ['encrypt'])],
    ['bad curve', async (s) => await s.generateKey({ name: 'ECDSA', namedCurve: 'K-256' }, false, ['sign'])],
    ['non-SHA hash', async (s) => await s.generateKey({ name: 'HMAC', hash: 'MD5' }, false, ['sign'])],
    ['extractable HKDF', async (s) => await s.importKey('raw', data, 'HKDF', true, ['deriveBits'])],
    ['export HKDF', async (s) => await s.exportKey('raw', await s.importKey('raw', data, 'HKDF', false, ['deriveBits']))],
    ['export not extractable', async (s) => await s.exportKey('raw', await s.importKey('raw', bytes(32), 'ChaCha20-Poly1305', false, ['encrypt']).catch(async () => await s.importKey('raw-secret', bytes(32), 'ChaCha20-Poly1305', false, ['encrypt'])))],
    ['wrong key for sign', async (s) => await s.sign('HMAC', await s.importKey('raw-secret', bytes(32), 'KMAC128', false, ['sign']), data)],
    ['public key of a secret', async (s) => await s.getPublicKey(await s.importKey('raw', bytes(16), 'AES-GCM', false, ['encrypt']), [])],
    ['derive with no usage', async (s) => await s.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: data, info: data }, await s.importKey('raw', data, 'HKDF', false, ['deriveKey']), 8)]
  ]
  for (const [what, run] of calls) it(what, async () => { await beside(run) })

  it('has Node\'s methods, tags and brand', () => {
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(node.subtle))) expect(typeof shim[name], name).toBe('function')
    expect(Object.prototype.toString.call(subtle)).toBe('[object SubtleCrypto]')
    expect(() => new (shim.constructor)()).toThrow('Illegal constructor')
  })
})

describe('supports', () => {
  const SubtleClass = shim.constructor
  const Real = real.constructor
  const names = ['AES-GCM', 'AES-KW', 'AES-OCB', 'ChaCha20-Poly1305', 'HMAC', 'KMAC128', 'HKDF', 'PBKDF2', 'Argon2id', 'SHA-256', 'SHA3-256', 'cSHAKE128', 'RSA-PSS', 'ECDSA', 'Ed25519', 'X25519']
  const operations = ['digest', 'generateKey', 'importKey', 'exportKey', 'sign', 'verify', 'encrypt', 'decrypt', 'deriveBits', 'deriveKey', 'wrapKey', 'unwrapKey', 'getPublicKey', 'encapsulateBits']
  const forms = (name: string): unknown[] => [name, { name, length: 256, hash: 'SHA-256', namedCurve: 'P-256', iv: bytes(12), salt: bytes(16), info: bytes(1), iterations: 1, saltLength: 32, modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), nonce: bytes(16), parallelism: 1, memory: 8, passes: 1 }]
  for (const name of names) {
    it(name, () => {
      const answers = (C: Subtle): unknown[] => operations.flatMap((operation) => forms(name).flatMap((form) => [null, 256, 'AES-GCM', { name: 'AES-GCM', length: 128 }].map((extra) => {
        try { return [operation, typeof form === 'string', typeof extra === 'object' ? JSON.stringify(extra) : extra, C.supports(operation, form, extra)] } catch (error) { return [operation, (error as Error).message] }
      })))
      expect(answers(SubtleClass)).toEqual(answers(Real))
    })
  }
})

const exported = (key: unknown, options?: object): Buffer => (key as { export: (options?: object) => Buffer }).export(options)

describe('the keys', () => {
  const made = async (): Promise<CryptoKey> => await shim.importKey('raw-secret', bytes(32), 'ChaCha20-Poly1305', true, ['encrypt'])

  it('computed here are CryptoKeys to every check an app can make', async () => {
    const key = await made()
    expect(key instanceof CryptoKey).toBe(true)
    expect(types.isCryptoKey(key)).toBe(true)
    expect(Object.prototype.toString.call(key)).toBe('[object CryptoKey]')
    expect(key.constructor).toBe(CryptoKey)
    expect(Object.keys(key)).toEqual([])
    expect(key.usages).toBe(key.usages)
    expect(key.algorithm).toBe(key.algorithm)
  })

  it('computed here refuse a structured clone instead of losing the key', async () => {
    const key = await made()
    expect(() => structuredClone(key)).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
  })

  it('give a KeyObject and take one back, as Node\'s', async () => {
    for (const [algorithm, usages] of [[{ name: 'AES-GCM' }, ['encrypt']], [{ name: 'HMAC', hash: 'SHA-256' }, ['sign']], [{ name: 'ChaCha20-Poly1305' }, ['encrypt']], [{ name: 'KMAC128' }, ['sign']]] as const) {
      const format = algorithm.name.startsWith('KMAC') || algorithm.name.startsWith('ChaCha') ? 'raw-secret' : 'raw'
      for (const extractable of [true, false]) {
        const mine = KeyObject.from(await shim.importKey(format, bytes(32), algorithm, extractable, usages))
        expect(exported(mine).toString('hex')).toBe(Buffer.from(bytes(32)).toString('hex'))
        const theirs = NodeKeyObject.from(await real.importKey(format, bytes(32), algorithm, extractable, usages))
        expect(exported(mine).toString('hex')).toBe(theirs.export().toString('hex'))
      }
      await beside(async (s) => {
        const object = s === shim ? createSecretKey(bytes(32)) : nodeCreateSecretKey(bytes(32))
        const key = (object as unknown as { toCryptoKey: (...args: unknown[]) => CryptoKey }).toCryptoKey(algorithm, true, usages)
        return [show(key), show(await s.exportKey('jwk', key))]
      })
    }
  })

  const CURVES = [
    [{ name: 'ECDSA', namedCurve: 'P-256' }, ['sign', 'verify'], { name: 'ECDSA', hash: 'SHA-256' }],
    [{ name: 'Ed25519' }, ['sign', 'verify'], 'Ed25519'],
    [{ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }, ['sign', 'verify'], 'RSASSA-PKCS1-v1_5']
  ] as const

  for (const [algorithm, usages, params] of CURVES) {
    it(`${algorithm.name}: KeyObject.from, getPublicKey and toCryptoKey`, async () => {
      for (const extractable of [true, false]) {
        const pair = await shim.generateKey(algorithm, extractable, usages)
        expect(show(pair.privateKey)).toMatchObject({ type: 'private', extractable, usages: ['sign'] })
        const signature = await shim.sign(params, pair.privateKey, data)
        const object = KeyObject.from(pair.privateKey)
        const spki = exported(createPublicKey(object), { format: 'der', type: 'spki' })
        expect(show(await shim.exportKey('spki', pair.publicKey))).toBe(spki.toString('hex'))
        const derived = await shim.getPublicKey(pair.privateKey, ['verify'])
        expect(await shim.verify(params, derived, signature, data)).toBe(true)
        const back = (object as unknown as { toCryptoKey: (...args: unknown[]) => CryptoKey }).toCryptoKey(algorithm, extractable, ['sign'])
        expect(show(back)).toEqual(show(pair.privateKey))
        expect(await shim.verify(params, pair.publicKey, await shim.sign(params, back, data), data)).toBe(true)
      }
      // A key from bytes has its KeyObject too.
      const source = await real.generateKey(algorithm, true, usages)
      const pkcs8 = await real.exportKey('pkcs8', source.privateKey)
      const imported = await shim.importKey('pkcs8', pkcs8, algorithm, false, ['sign'])
      expect(exported(KeyObject.from(imported), { format: 'der', type: 'pkcs8' }).toString('hex')).toBe(NodeKeyObject.from(source.privateKey).export({ format: 'der', type: 'pkcs8' }).toString('hex'))
    })
  }

  it('refuses toCryptoKey as Node does', async () => {
    const secret = (s: Subtle, length = 32): { toCryptoKey: (...args: unknown[]) => unknown } => (s === shim ? createSecretKey(bytes(length)) : nodeCreateSecretKey(bytes(length))) as never
    await beside(async (s) => secret(s, 17).toCryptoKey('AES-GCM', true, ['encrypt']))
    await beside(async (s) => secret(s).toCryptoKey('AES-GCM', true, []))
    await beside(async (s) => secret(s).toCryptoKey('AES-GCM', true, ['sign']))
    await beside(async (s) => secret(s).toCryptoKey('HKDF', true, ['deriveBits']))
    await beside(async (s) => secret(s).toCryptoKey('ECDSA', true, ['sign']))
  })
})

const hex = (value: ArrayBuffer): string => Buffer.from(value).toString('hex')

describe('a SHA-3 hash with RSA and ECDSA, each side using the other\'s keys', () => {
  const sides = [['node', real, shim], ['the shim', shim, real]] as const
  const data = new Uint8Array([1, 2, 3, 4, 5])
  const rsaParams = (name: string, hash: string): RsaHashedKeyGenParams => ({ name, modulusLength: 1536, publicExponent: Uint8Array.of(1, 0, 1), hash })

  for (const [maker, from, to] of sides) {
    for (const hash of ['SHA3-256', 'SHA3-384', 'SHA3-512']) {
      it.each(['RSASSA-PKCS1-v1_5', 'RSA-PSS'])(`signs and verifies %s ${hash} with keys ${maker} made`, async (name) => {
        const pair = await from.generateKey(rsaParams(name, hash), true, ['sign', 'verify']) as CryptoKeyPair
        const scheme = { name, saltLength: 32 }
        const moved = {
          privateKey: await to.importKey('pkcs8', await from.exportKey('pkcs8', pair.privateKey), { name, hash }, true, ['sign']),
          publicKey: await to.importKey('jwk', await from.exportKey('jwk', pair.publicKey), { name, hash }, true, ['verify'])
        }
        expect(await from.verify(scheme, pair.publicKey, await to.sign(scheme, moved.privateKey, data), data)).toBe(true)
        const theirs = await from.sign(scheme, pair.privateKey, data)
        expect(await to.verify(scheme, moved.publicKey, theirs, data)).toBe(true)
        expect(await to.verify(scheme, moved.publicKey, theirs, data.slice(1))).toBe(false)
      })
    }

    it(`opens what the other encrypted with RSA-OAEP SHA3-256 and keys ${maker} made`, async () => {
      const name = 'RSA-OAEP'
      const hash = 'SHA3-256'
      const pair = await from.generateKey(rsaParams(name, hash), true, ['encrypt', 'decrypt']) as CryptoKeyPair
      const priv = await to.importKey('jwk', await from.exportKey('jwk', pair.privateKey), { name, hash }, false, ['decrypt'])
      const pub = await to.importKey('spki', await from.exportKey('spki', pair.publicKey), { name, hash }, true, ['encrypt'])
      const scheme = { name, label: new Uint8Array([9]) }
      expect(hex(await to.decrypt(scheme, priv, await from.encrypt(scheme, pair.publicKey, data)))).toBe(hex(data.buffer))
      expect(hex(await from.decrypt(scheme, pair.privateKey, await to.encrypt(scheme, pub, data)))).toBe(hex(data.buffer))
    })

    it.each(['P-256', 'P-384', 'P-521'])(`signs and verifies ECDSA with SHA-3 and %s keys ${maker} made`, async (namedCurve) => {
      const algorithm = { name: 'ECDSA', namedCurve }
      const pair = await from.generateKey(algorithm, true, ['sign', 'verify']) as CryptoKeyPair
      const priv = await to.importKey('jwk', await from.exportKey('jwk', pair.privateKey), algorithm, false, ['sign'])
      const pub = await to.importKey('raw', await from.exportKey('raw', pair.publicKey), algorithm, true, ['verify'])
      for (const hash of ['SHA3-256', 'SHA3-512']) {
        const scheme = { name: 'ECDSA', hash }
        expect(await from.verify(scheme, pair.publicKey, await to.sign(scheme, priv, data), data)).toBe(true)
        expect(await to.verify(scheme, pub, await from.sign(scheme, pair.privateKey, data), data)).toBe(true)
        expect(await to.verify(scheme, pub, await from.sign(scheme, pair.privateKey, data), data.slice(1))).toBe(false)
      }
    })
  }

  it('describes, exports and refuses an RSA SHA-3 key as Node does', async () => {
    const seen = async (api: Subtle): Promise<unknown[]> => {
      const pair = await api.generateKey(rsaParams('RSA-PSS', 'SHA3-256'), false, ['sign', 'verify']) as CryptoKeyPair
      const jwk = await api.exportKey('jwk', pair.publicKey)
      const fail = async (run: () => Promise<unknown>): Promise<string> => await run().then(() => 'done', (error: Error) => `${error.name}: ${error.message}`)
      return [
        { ...pair.publicKey.algorithm }, pair.privateKey.extractable, pair.publicKey.extractable, pair.privateKey.usages, Object.keys(jwk).sort(), jwk.alg,
        await fail(async () => await api.exportKey('pkcs8', pair.privateKey)),
        await fail(async () => await api.importKey('jwk', jwk, { name: 'RSA-PSS', hash: 'SHA3-256' }, true, ['sign'])),
        await fail(async () => await api.importKey('jwk', { ...jwk, alg: 'PS256' }, { name: 'RSA-PSS', hash: 'SHA3-256' }, true, ['verify']))
      ]
    }
    expect(await seen(shim)).toEqual(await seen(real))
  })

  it('answers KeyObject.from and toCryptoKey for an RSA SHA-3 key', async () => {
    const name = 'RSASSA-PKCS1-v1_5'
    const pair = await shim.generateKey(rsaParams(name, 'SHA3-256'), true, ['sign', 'verify']) as CryptoKeyPair
    const object = KeyObject.from(pair.publicKey) as Subtle
    const back = object.toCryptoKey({ name, hash: 'SHA3-256' }, true, ['verify'])
    expect(await shim.verify(name, back, await shim.sign(name, pair.privateKey, data), data)).toBe(true)
  })
})

it('words a wrong usage of toCryptoKey on an RSA key as Node does', async () => {
  const pair = await real.generateKey({ name: 'RSA-PSS', modulusLength: 1024, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }, true, ['sign', 'verify'])
  const spki = Buffer.from(await real.exportKey('spki', pair.publicKey))
  const said = (object: Subtle): string => {
    try {
      object.toCryptoKey({ name: 'RSA-PSS', hash: 'SHA-256' }, true, ['sign'])
      return 'done'
    } catch (error) {
      return `${(error as Error).name}: ${(error as Error).message}`
    }
  }
  const input = { key: spki, format: 'der' as const, type: 'spki' as const }
  expect(said(createPublicKey(input) as Subtle)).toBe(said(NodeKeyObject.from(pair.publicKey) as Subtle))
})

it('takes a CryptoKey in createPublicKey and createPrivateKey as Node does', async () => {
  const made = async (api: Subtle, create: (key: never) => unknown, half: 'publicKey' | 'privateKey'): Promise<string> => {
    const pair = await api.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    try {
      const object = create(pair[half] as never) as { type: string, asymmetricKeyType: string }
      return `${object.type} ${object.asymmetricKeyType}`
    } catch (error) {
      return `${(error as { code?: string }).code}`
    }
  }
  for (const half of ['publicKey', 'privateKey'] as const) {
    expect(await made(shim, createPublicKey, half)).toBe(await made(real, nodeCreatePublicKey, half))
    expect(await made(shim, createPrivateKey, half)).toBe(await made(real, nodeCreatePrivateKey, half))
  }
})

it.each(['SHA3-256', 'SHA3-512'])('refuses an RSA-PSS salt that does not fit, with %s, as Node does', async (hash) => {
  const said = async (api: Subtle): Promise<unknown> => {
    const pair = await api.generateKey({ name: 'RSA-PSS', modulusLength: 1024, publicExponent: Uint8Array.of(1, 0, 1), hash }, false, ['sign', 'verify'])
    return await api.sign({ name: 'RSA-PSS', saltLength: 1000 }, pair.privateKey, data).then(() => 'done', (error: Error & { cause?: { code?: string, message?: string } }) => [error.name, error.message, error.cause?.code, error.cause?.message])
  }
  expect(await said(shim)).toEqual(await said(real))
})
