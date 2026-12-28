// `generateKey`, `generateKeySync`, `generateKeyPair` and `generateKeyPairSync` of the page, held to Node's own crypto: each
// call that fails, fails with Node's class, code and message (and from the call or from the callback, as Node does); each
// key it makes has the shape Node's has, is accepted by Node, and works there. A key is random, so a comparison of two
// keys is a comparison of their shape: the class, the type, the details, the encodings' framing.

import * as nodeCrypto from 'node:crypto'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as page from '../crypto.js'
import { bytesToBigInt, fromBase64Url } from '../crypto-asn1.js'
import { generateRsaAsync, generateRsaSync, rsaFromPrimes } from '../crypto-rsa-generation.js'

type Anything = (...args: unknown[]) => unknown
interface Generators { generateKey: Anything, generateKeySync: Anything, generateKeyPair: Anything, generateKeyPairSync: Anything }
const shim = page as unknown as Generators
const real = nodeCrypto as unknown as Generators

afterEach(() => { vi.restoreAllMocks() })

/** The SPKI bytes of a public key, which is what two keys of different implementations are compared by. */
const spki = (key: nodeCrypto.KeyObject): Buffer => Buffer.from(key.export({ format: 'der', type: 'spki' }))
const asNumber = (_key: string, value: unknown): unknown => typeof value === 'bigint' ? Number(value) : value
const isKeyObject = (value: unknown): value is nodeCrypto.KeyObject => typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string' && typeof (value as { equals?: unknown }).equals === 'function'

/** What a returned value is, without what is random in it: a key by its class and details, an encoding by its framing. */
function shape (value: unknown, exactLength: boolean): unknown {
  if (isKeyObject(value)) {
    return { class: value.constructor.name, type: value.type, asymmetricKeyType: value.asymmetricKeyType, details: JSON.stringify(value.asymmetricKeyDetails, asNumber), size: value.symmetricKeySize }
  }
  if (typeof value === 'string') {
    const lines = value.split('\n').filter((line) => line !== '')
    return { pem: [lines[0], lines.at(-1), lines[1]?.startsWith('Proc-Type') ? lines[2]?.split(',')[0] : ''], length: exactLength ? value.length : 0 }
  }
  if (value instanceof Uint8Array) return `Buffer(${exactLength ? value.length : '?'})`
  if (typeof value === 'object' && value !== null) {
    const jwk = value as Record<string, unknown>
    return { keys: Object.keys(jwk).join(','), kty: jwk.kty, crv: jwk.crv }
  }
  return value
}

const exactOf = (type: unknown, options: unknown): boolean => type !== 'rsa' && type !== 'rsa-pss' && !JSON.stringify(options ?? {}).includes('pkcs1')

/** What a call does: throws (class, code, message), or gives a value in its shape. */
function outcome (call: () => unknown, exact = false): string {
  try {
    const value = call()
    if (typeof value === 'object' && value !== null && 'publicKey' in value && 'privateKey' in value) {
      const pair = value as { publicKey: unknown, privateKey: unknown }
      return `returns ${JSON.stringify({ publicKey: shape(pair.publicKey, exact), privateKey: shape(pair.privateKey, exact) })}`
    }
    return `returns ${JSON.stringify(shape(value, exact))}`
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    return `throws ${(error as Error).constructor.name} ${String(code)} ${message}`
  }
}

/** What a callback form does: the throw from the call, or the error the callback gets, or the pair it gets. */
async function callbackOutcome (generate: Anything, type: unknown, options: unknown, exact: boolean): Promise<string> {
  let deliver: (args: unknown[]) => void = () => {}
  const delivered = new Promise<unknown[]>((resolve) => { deliver = resolve })
  try {
    generate(type, options, (...args: unknown[]) => { deliver(args) })
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    return `throws from the call ${(error as Error).constructor.name} ${String(code)} ${message}`
  }
  const args = await delivered
  if (args[0] !== null && args[0] !== undefined) {
    const { code, message } = args[0] as { code?: string, message: string }
    return `calls back with ${args.length} argument(s): ${(args[0] as Error).constructor.name} ${String(code)} ${message}`
  }
  return `calls back with ${args.length} argument(s): ${JSON.stringify(args.slice(1).map((value) => shape(value, exact)))}`
}

// ------------------------------------------------------------------------------------------------ generateKey

const secretCases: ReadonlyArray<readonly [string, unknown, unknown]> = [
  ['an HMAC key of 8 bits', 'hmac', { length: 8 }],
  ['an HMAC key of 12 bits (one byte)', 'hmac', { length: 12 }],
  ['an HMAC key of 256 bits', 'hmac', { length: 256 }],
  ['an HMAC key of 2^31 - 1 bits is not made here, but 2^31 is out of range', 'hmac', { length: 2 ** 31 }],
  ['an HMAC key of 7 bits', 'hmac', { length: 7 }],
  ['an HMAC key of 1.5 bits', 'hmac', { length: 1.5 }],
  ['an HMAC key of NaN bits', 'hmac', { length: NaN }],
  ['an HMAC key of Infinity bits', 'hmac', { length: Infinity }],
  ['an HMAC key of "8" bits', 'hmac', { length: '8' }],
  ['an HMAC key of 8n bits', 'hmac', { length: 8n }],
  ['an HMAC key with no length', 'hmac', {}],
  ['an HMAC key with a null length', 'hmac', { length: null }],
  ['an HMAC key with a long string for a length', 'hmac', { length: 'a'.repeat(40) }],
  ['an HMAC key with an object for a length', 'hmac', { length: {} }],
  ['an HMAC key with a Date for a length', 'hmac', { length: new Date(0) }],
  ['an AES key of 128 bits', 'aes', { length: 128 }],
  ['an AES key of 192 bits', 'aes', { length: 192 }],
  ['an AES key of 256 bits', 'aes', { length: 256 }],
  ['an AES key of 128.0 bits', 'aes', { length: 128.0 }],
  ['an AES key of 100 bits', 'aes', { length: 100 }],
  ['an AES key of "128" bits', 'aes', { length: '128' }],
  ['an AES key of null bits', 'aes', { length: null }],
  ['an AES key of an array of bits', 'aes', { length: [1, 2] }],
  ['an AES key of an object of bits', 'aes', { length: { a: 1 } }],
  ['an AES key of a function of bits', 'aes', { length: () => 1 }],
  ['an AES key of 12n bits', 'aes', { length: 12n }],
  ['an AES key of -0 bits', 'aes', { length: -0 }],
  ['an AES key of a symbol of bits', 'aes', { length: Symbol('s') }],
  ['an AES key with no length', 'aes', {}],
  ['a type that is not a string', 1, { length: 128 }],
  ['no type', undefined, { length: 128 }],
  ['a type of another case', 'HMAC', { length: 128 }],
  ['an unknown type', 'foo', { length: 128 }],
  ['an unknown type and no options', 'foo', undefined],
  ['no options', 'hmac', undefined],
  ['null options', 'hmac', null],
  ['array options', 'hmac', []],
  ['string options', 'hmac', 'x'],
  ['number options', 'aes', 5],
  ['a Map for options', 'hmac', new Map()],
  ['options with no prototype', 'hmac', Object.assign(Object.create(null) as object, { length: 16 })],
  ['a getter for the length', 'hmac', { get length () { return 16 } }]
]

describe('generateKeySync', () => {
  it('encrypts with the bytes of a passphrase held in shared memory', () => {
    const passphrase = new SharedArrayBuffer(6)
    new Uint8Array(passphrase).set(Buffer.from('secret'))
    const { privateKey } = (page as unknown as typeof nodeCrypto).generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: passphrase as never }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
    expect(nodeCrypto.createPrivateKey({ key: privateKey, passphrase: 'secret' }).asymmetricKeyType).toBe('ed25519')
  })

  it.each(secretCases)('%s', (_label, type, options) => {
    expect(outcome(() => shim.generateKeySync(type, options))).toBe(outcome(() => real.generateKeySync(type, options)))
  })

  it('makes a key of the bytes the length says, each key different from the last', () => {
    const sizes = [8, 9, 12, 16, 128, 192, 256, 1000].map((length) => (shim.generateKeySync('hmac', { length }) as nodeCrypto.KeyObject).symmetricKeySize)
    expect(sizes).toEqual([1, 1, 1, 2, 16, 24, 32, 125])
    const a = shim.generateKeySync('aes', { length: 256 }) as nodeCrypto.KeyObject
    const b = shim.generateKeySync('aes', { length: 256 }) as nodeCrypto.KeyObject
    expect(a.equals(b)).toBe(false)
    expect(a.export().length).toBe(32)
    expect((a.export({ format: 'jwk' }) as { kty: string }).kty).toBe('oct')
  })

  it('makes a key longer than the 65536 bytes the random source gives a call, with no repeated block', () => {
    const key = (shim.generateKeySync('hmac', { length: 8 * 200_000 }) as nodeCrypto.KeyObject).export()
    expect(key.length).toBe(200_000)
    const blocks = new Set<string>()
    for (let at = 0; at + 65_536 <= key.length; at += 65_536) blocks.add(key.subarray(at, at + 32).toString('hex'))
    expect(blocks.size).toBe(3)
  })

  it('makes a key Node uses: an AES key encrypts here and decrypts in Node, an HMAC key signs the same in both', () => {
    const aes = shim.generateKeySync('aes', { length: 256 }) as nodeCrypto.KeyObject
    const iv = Buffer.alloc(16, 7)
    const cipher = page.createCipheriv('aes-256-cbc', aes as never, iv)
    const sealed = Buffer.concat([Buffer.from(cipher.update('attack at dawn')), Buffer.from(cipher.final())])
    const decipher = nodeCrypto.createDecipheriv('aes-256-cbc', aes.export(), iv)
    expect(Buffer.concat([decipher.update(sealed), decipher.final()]).toString()).toBe('attack at dawn')
    const hmac = shim.generateKeySync('hmac', { length: 512 }) as nodeCrypto.KeyObject
    expect(page.createHmac('sha256', hmac as never).update('x').digest('hex')).toBe(nodeCrypto.createHmac('sha256', hmac.export()).update('x').digest('hex'))
  })
})

describe('generateKey', () => {
  it.each(secretCases)('%s', async (_label, type, options) => {
    expect(await callbackOutcome(shim.generateKey, type, options, false)).toBe(await callbackOutcome(real.generateKey, type, options, false))
  })

  it('takes the options as the callback when there are none, and wants a callback', async () => {
    for (const generate of [shim.generateKey, real.generateKey]) {
      expect(outcome(() => generate('hmac', { length: 128 }))).toBe(outcome(() => real.generateKey('hmac', { length: 128 })))
      expect(outcome(() => generate('hmac', { length: 128 }, 'x'))).toBe(outcome(() => real.generateKey('hmac', { length: 128 }, 'x')))
      expect(outcome(() => generate())).toBe(outcome(() => real.generateKey()))
      expect(outcome(() => generate(1, () => {}))).toBe(outcome(() => real.generateKey(1, () => {})))
      expect(outcome(() => generate('hmac', () => {}))).toBe(outcome(() => real.generateKey('hmac', () => {})))
    }
  })

  it('calls back later than the call, with the error null and the key', async () => {
    const order: string[] = []
    const done = new Promise<unknown[]>((resolve) => {
      shim.generateKey('aes', { length: 128 }, (...args: unknown[]) => { order.push('callback'); resolve(args) })
    })
    order.push('after the call')
    const args = await done
    expect(order).toEqual(['after the call', 'callback'])
    expect(args[0]).toBeNull()
    expect((args[1] as nodeCrypto.KeyObject).symmetricKeySize).toBe(16)
  })

  it('is promisified to the key', async () => {
    const key = await promisify(page.generateKey as never as (type: string, options: object, callback: (error: Error | null, key: unknown) => void) => void)('aes', { length: 128 }) as nodeCrypto.KeyObject
    expect(key.type).toBe('secret')
  })
})

// ------------------------------------------------------------------------------------------------ generateKeyPair arguments

const RSA = { modulusLength: 512 }
const PSS = { modulusLength: 512 }
const EC = { namedCurve: 'P-256' }
const keyTypes: ReadonlyArray<readonly [string, object]> = [['rsa', RSA], ['rsa-pss', PSS], ['ec', EC], ['ed25519', {}], ['x25519', {}]]

const publicEncodings: unknown[] = [
  undefined, null, { type: 'spki', format: 'pem' }, { type: 'spki', format: 'der' }, { format: 'jwk' }, { type: 'pkcs1', format: 'pem' },
  { type: 'pkcs1', format: 'der' }, { type: 'pkcs8', format: 'pem' }, { type: 'sec1', format: 'pem' }, { format: 'pem' }, { type: 'spki' }, {},
  'x', 5, [], { format: 'x', type: 'spki' }, { format: 'jwk', type: 'zzz' }, { format: 'jwk', type: 'spki' }
]
const privateEncodings: unknown[] = [
  undefined, null, { type: 'pkcs8', format: 'pem' }, { type: 'pkcs8', format: 'der' }, { type: 'pkcs1', format: 'pem' }, { type: 'pkcs1', format: 'der' },
  { type: 'sec1', format: 'pem' }, { type: 'sec1', format: 'der' }, { format: 'jwk' }, { type: 'spki', format: 'pem' }, {}, { format: 'pem' }, 'x', 5, [],
  { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc' },
  { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x' },
  { type: 'pkcs8', format: 'der', cipher: 'aes-256-cbc', passphrase: 'x' },
  { type: 'pkcs8', format: 'pem', cipher: 'foo', passphrase: 'x' },
  { type: 'pkcs8', format: 'pem', cipher: 5, passphrase: 'x' },
  { type: 'pkcs8', format: 'pem', cipher: {}, passphrase: 'x' },
  { type: 'pkcs8', format: 'pem', passphrase: 'x' },
  { type: 'pkcs8', format: 'pem', cipher: null, passphrase: 'x' },
  { type: 'pkcs8', format: 'pem', cipher: '', passphrase: 'x' },
  { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 5 },
  { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: {} },
  { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: '' },
  { type: 'pkcs8', format: 'pem', cipher: 'AES-256-CBC', passphrase: Buffer.from('x') },
  { type: 'pkcs8', format: 'pem', cipher: 'aes-128-cbc', passphrase: new Uint8Array([1, 2]).buffer },
  { type: 'pkcs8', format: 'pem', cipher: 'des-ede3-cbc', passphrase: '7879', encoding: 'hex' },
  { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x', encoding: 'nope' },
  { type: 'pkcs1', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x' },
  { type: 'pkcs1', format: 'der', cipher: 'aes-256-cbc', passphrase: 'x' },
  { type: 'sec1', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x' },
  { type: 'sec1', format: 'der', cipher: 'aes-256-cbc', passphrase: 'x' },
  { format: 'jwk', cipher: 'aes-256-cbc', passphrase: 'x' },
  { format: 'jwk', cipher: 'foo', passphrase: 'x' },
  { format: 'jwk', passphrase: 'x' }
]

describe('generateKeyPairSync: what each key type does with the encodings it is asked for', () => {
  const cases = keyTypes.flatMap(([type, base]) => [
    ...publicEncodings.map((encoding) => [`${type} public ${JSON.stringify(encoding)}`, type, { ...base, publicKeyEncoding: encoding }] as const),
    ...privateEncodings.map((encoding) => [`${type} private ${JSON.stringify(encoding, (_k, v: unknown) => typeof v === 'object' && v !== null && ArrayBuffer.isView(v) ? 'bytes' : v)}`, type, { ...base, privateKeyEncoding: encoding }] as const)
  ])
  it.each(cases)('%s', (_label, type, options) => {
    expect(outcome(() => shim.generateKeyPairSync(type, options), exactOf(type, options))).toBe(outcome(() => real.generateKeyPairSync(type, options), exactOf(type, options)))
  })

  it.each(keyTypes)('%s with both encodings at once and with the key objects', (type, base) => {
    const both = { ...base, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }
    expect(outcome(() => shim.generateKeyPairSync(type, both), exactOf(type, both))).toBe(outcome(() => real.generateKeyPairSync(type, both), exactOf(type, both)))
    expect(outcome(() => shim.generateKeyPairSync(type, base), true)).toBe(outcome(() => real.generateKeyPairSync(type, base), true))
  })
})

describe('generateKeyPairSync: its arguments', () => {
  const cases: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['no arguments', undefined, undefined],
    ['a number for the type', 1, undefined],
    ['no options for rsa', 'rsa', undefined],
    ['null options for rsa', 'rsa', null],
    ['empty options for rsa', 'rsa', {}],
    ['an unknown type', 'foo', undefined],
    ['an unknown type with options', 'foo', {}],
    ['an empty type', '', {}],
    ['an empty type with an encoding', '', { publicKeyEncoding: { format: 'pem', type: 'spki' } }],
    ['a type of another case', 'RSA', RSA],
    ['an unknown type with a public encoding', 'foo', { publicKeyEncoding: { format: 'pem', type: 'spki' } }],
    ['an unknown type with a bad public encoding', 'foo', { publicKeyEncoding: { format: 'pem' } }],
    ['ed25519 with no options', 'ed25519', undefined],
    ['ed25519 with null options', 'ed25519', null],
    ['ed25519 with a number for options', 'ed25519', 1],
    ['ed25519 with a string for options', 'ed25519', 'x'],
    ['ed25519 with an array for options', 'ed25519', []],
    ['ed25519 with options it ignores', 'ed25519', { anything: 1 }],
    ['x25519 with a function for options', 'x25519', () => {}],
    ['a modulus below the floor', 'rsa', { modulusLength: 511 }],
    ['a modulus of 0', 'rsa', { modulusLength: 0 }],
    ['a modulus of 1', 'rsa', { modulusLength: 1 }],
    ['a negative modulus', 'rsa', { modulusLength: -1 }],
    ['a fractional modulus', 'rsa', { modulusLength: 1.5 }],
    ['a modulus that is a string', 'rsa', { modulusLength: '2048' }],
    ['a modulus of 2^32', 'rsa', { modulusLength: 2 ** 32 }],
    ['a modulus of 513 bits', 'rsa', { modulusLength: 513 }],
    ['a public exponent of 0', 'rsa', { modulusLength: 512, publicExponent: 0 }],
    ['a public exponent of 1', 'rsa', { modulusLength: 512, publicExponent: 1 }],
    ['a public exponent of 2', 'rsa', { modulusLength: 512, publicExponent: 2 }],
    ['a public exponent of 3', 'rsa', { modulusLength: 512, publicExponent: 3 }],
    ['a public exponent of 4', 'rsa', { modulusLength: 512, publicExponent: 4 }],
    ['a public exponent of 5', 'rsa', { modulusLength: 512, publicExponent: 5 }],
    ['a public exponent of 15', 'rsa', { modulusLength: 512, publicExponent: 15 }],
    ['a public exponent of 2^32 - 1', 'rsa', { modulusLength: 512, publicExponent: 2 ** 32 - 1 }],
    ['a public exponent of 2^32', 'rsa', { modulusLength: 512, publicExponent: 2 ** 32 }],
    ['a negative public exponent', 'rsa', { modulusLength: 512, publicExponent: -1 }],
    ['a public exponent that is a string', 'rsa', { modulusLength: 512, publicExponent: '3' }],
    ['a null public exponent', 'rsa', { modulusLength: 512, publicExponent: null }],
    ['a small modulus and a bad public exponent', 'rsa', { modulusLength: 511, publicExponent: 2 }],
    ['a modulus below the floor and a bad cipher', 'rsa', { modulusLength: 511, privateKeyEncoding: { format: 'pem', type: 'pkcs8', cipher: 'foo', passphrase: 'x' } }],
    ['an RSA-PSS key with no limits', 'rsa-pss', PSS],
    ['a digest', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha256' }],
    ['a mask digest', 'rsa-pss', { ...PSS, mgf1HashAlgorithm: 'sha256' }],
    ['a digest and a mask digest', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha384' }],
    ['a salt length', 'rsa-pss', { ...PSS, saltLength: 32 }],
    ['a salt length of 0', 'rsa-pss', { ...PSS, saltLength: 0 }],
    ['a salt length beyond the modulus', 'rsa-pss', { ...PSS, saltLength: 200 }],
    ['the largest salt length', 'rsa-pss', { ...PSS, saltLength: 2 ** 31 - 1 }],
    ['a negative salt length', 'rsa-pss', { ...PSS, saltLength: -1 }],
    ['a salt length of 2^31', 'rsa-pss', { ...PSS, saltLength: 2 ** 31 }],
    ['a fractional salt length', 'rsa-pss', { ...PSS, saltLength: 1.5 }],
    ['a salt length that is a string', 'rsa-pss', { ...PSS, saltLength: '3' }],
    ['a null salt length', 'rsa-pss', { ...PSS, saltLength: null }],
    ['sha512 with its own salt length', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha512' }],
    ['sha512 with SHA-1 for the mask', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha512', mgf1HashAlgorithm: 'sha1' }],
    ['sha512-256', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha512-256' }],
    ['sha224', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha224' }],
    ['sha384', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha384' }],
    ['sha1', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha1' }],
    ['an unknown digest', 'rsa-pss', { ...PSS, hashAlgorithm: 'foo' }],
    ['an unknown mask digest', 'rsa-pss', { ...PSS, mgf1HashAlgorithm: 'foo' }],
    ['an unknown digest and an unknown mask digest', 'rsa-pss', { ...PSS, hashAlgorithm: 'foo', mgf1HashAlgorithm: 'bar' }],
    ['an unknown digest and a bad cipher', 'rsa-pss', { ...PSS, hashAlgorithm: 'foo', privateKeyEncoding: { format: 'pem', type: 'pkcs8', cipher: 'foo', passphrase: 'x' } }],
    ['an unknown mask digest and a bad cipher', 'rsa-pss', { ...PSS, mgf1HashAlgorithm: 'foo', privateKeyEncoding: { format: 'pem', type: 'pkcs8', cipher: 'foo', passphrase: 'x' } }],
    ['an empty digest', 'rsa-pss', { ...PSS, hashAlgorithm: '' }],
    ['a digest that is a number', 'rsa-pss', { ...PSS, hashAlgorithm: 5 }],
    ['a null digest', 'rsa-pss', { ...PSS, hashAlgorithm: null }],
    ['a mask digest that is a number', 'rsa-pss', { ...PSS, mgf1HashAlgorithm: 5 }],
    ...['SHA256', 'sha-256', 'SHA2-256', 'RSA-SHA256', 'sha256WithRSAEncryption', '2.16.840.1.101.3.4.2.1', 'Sha512-256', 'SHA-512/256', 'SHA2-512/224', 'rsa-sha512/224', 'sha512/256', 'sha-512-256', 'SHA-1', 'ssl3-sha1', 'RSA-SHA1-2', ' sha1', 'sha-3'].map((name) => [`the digest spelled ${name}`, 'rsa-pss', { ...PSS, hashAlgorithm: name }] as const),
    ['the deprecated digest option', 'rsa-pss', { ...PSS, hash: 'sha256' }],
    ['the deprecated mask digest option', 'rsa-pss', { ...PSS, mgf1Hash: 'sha256' }],
    ['the deprecated digest option as a number', 'rsa-pss', { ...PSS, hash: 5 }],
    ['the deprecated digest and the new one, different', 'rsa-pss', { ...PSS, hash: 'sha256', hashAlgorithm: 'sha512' }],
    ['the deprecated digest and the new one, the same', 'rsa-pss', { ...PSS, hash: 'sha256', hashAlgorithm: 'sha256' }],
    ['the deprecated digest and an empty new one', 'rsa-pss', { ...PSS, hash: 'sha256', hashAlgorithm: '' }],
    ['the deprecated mask digest and the new one, different', 'rsa-pss', { ...PSS, mgf1Hash: 'sha256', mgf1HashAlgorithm: 'sha512' }],
    ['a P-256 key by its NIST name', 'ec', { namedCurve: 'P-256' }],
    ['a P-256 key by its OpenSSL name', 'ec', { namedCurve: 'prime256v1' }],
    ['a P-256 key by an alias OpenSSL does not have', 'ec', { namedCurve: 'secp256r1' }],
    ['a P-384 key', 'ec', { namedCurve: 'P-384' }],
    ['a P-384 key by its OpenSSL name', 'ec', { namedCurve: 'secp384r1' }],
    ['a P-521 key', 'ec', { namedCurve: 'P-521' }],
    ['a P-521 key by its OpenSSL name', 'ec', { namedCurve: 'secp521r1' }],
    ['a secp256k1 key', 'ec', { namedCurve: 'secp256k1' }],
    ['a curve name of another case', 'ec', { namedCurve: 'p-256' }],
    ['a curve name without the dash', 'ec', { namedCurve: 'P256' }],
    ['a curve name in capitals', 'ec', { namedCurve: 'SECP256K1' }],
    ['an unknown curve', 'ec', { namedCurve: 'foo' }],
    ['an empty curve', 'ec', { namedCurve: '' }],
    ['a curve that is an object identifier', 'ec', { namedCurve: '1.2.840.10045.3.1.7' }],
    ['an Ed25519 name for a curve', 'ec', { namedCurve: 'ed25519' }],
    ['no curve', 'ec', {}],
    ['no options for ec', 'ec', undefined],
    ['a curve that is not a string', 'ec', { namedCurve: 5 }],
    ['named parameters', 'ec', { namedCurve: 'P-256', paramEncoding: 'named' }],
    ['null parameter encoding', 'ec', { namedCurve: 'P-256', paramEncoding: null }],
    ['a bad parameter encoding', 'ec', { namedCurve: 'P-256', paramEncoding: 'x' }],
    ['a parameter encoding that is an object', 'ec', { namedCurve: 'P-256', paramEncoding: { a: 1, b: [1, 2, { c: 3 }] } }],
    ['a long parameter encoding', 'ec', { namedCurve: 'P-256', paramEncoding: 'a'.repeat(200) }],
    ['a bad parameter encoding and an unknown curve', 'ec', { namedCurve: 'foo', paramEncoding: 'x' }],
    ['a parameter encoding with a backslash', 'ec', { namedCurve: 'P-256', paramEncoding: 'a\\b' }],
    ['a parameter encoding with both quote marks', 'ec', { namedCurve: 'P-256', paramEncoding: 'a\'b"c' }],
    ['a parameter encoding with all three quote marks and a control character', 'ec', { namedCurve: 'P-256', paramEncoding: 'a\'b"c`\n\x7f' }],
    ['a public encoding type with a quote and a backslash', 'rsa', { modulusLength: 512, publicKeyEncoding: { format: 'pem', type: "it's \\" } }],
    ['an unknown curve and a bad cipher', 'ec', { namedCurve: 'foo', privateKeyEncoding: { format: 'pem', type: 'pkcs8', cipher: 'foo', passphrase: 'x' } }]
  ]
  it.each(cases)('%s', (_label, type, options) => {
    expect(outcome(() => shim.generateKeyPairSync(type, options), true)).toBe(outcome(() => real.generateKeyPairSync(type, options), true))
  })
})

// ------------------------------------------------------------------------------------------------ generateKeyPair

describe('generateKeyPair', () => {
  const cases: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['an RSA key', 'rsa', RSA],
    ['an RSA-PSS key with limits', 'rsa-pss', { ...PSS, hashAlgorithm: 'sha256', saltLength: 20 }],
    ['an EC key', 'ec', EC],
    ['an Ed25519 key', 'ed25519', undefined],
    ['an X25519 key', 'x25519', {}],
    ['an EC key as PEM and DER', 'ec', { ...EC, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'sec1', format: 'der' } }],
    ['an Ed25519 key as JWK', 'ed25519', { publicKeyEncoding: { format: 'jwk' }, privateKeyEncoding: { format: 'jwk' } }],
    ['no type', undefined, undefined],
    ['an unknown type', 'foo', {}],
    ['no options for rsa', 'rsa', undefined],
    ['a bad modulus (from the call)', 'rsa', {}],
    ['a modulus below the floor (from the callback)', 'rsa', { modulusLength: 511 }],
    ['a public exponent of 0 (from the callback)', 'rsa', { ...RSA, publicExponent: 0 }],
    ['a public exponent of 2 (from the callback)', 'rsa', { ...RSA, publicExponent: 2 }],
    ['an unknown digest (from the call)', 'rsa-pss', { ...PSS, hashAlgorithm: 'foo' }],
    ['an unknown curve (from the call)', 'ec', { namedCurve: 'foo' }],
    ['a bad parameter encoding (from the call)', 'ec', { namedCurve: 'P-256', paramEncoding: 'x' }],
    ['an unknown cipher (from the call)', 'ec', { ...EC, privateKeyEncoding: { format: 'pem', type: 'pkcs8', cipher: 'foo', passphrase: 'x' } }],
    ['a JWK for a PSS key (from the callback)', 'rsa-pss', { ...PSS, publicKeyEncoding: { format: 'jwk' } }],
    ['a bad encoding (from the call)', 'ec', { ...EC, publicKeyEncoding: { format: 'x' } }],
    ['null options', 'ed25519', null],
    ['an encrypted private key', 'ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x' } }]
  ]
  it.each(cases)('%s', async (_label, type, options) => {
    const exact = exactOf(type, options)
    const callback = await callbackOutcome(shim.generateKeyPair, type, options, exact)
    expect(callback).toBe(await callbackOutcome(real.generateKeyPair, type, options, exact))
  })

  it('takes the options as the callback when there are none, and wants a callback', async () => {
    expect(outcome(() => shim.generateKeyPair('ed25519', {}, undefined))).toBe(outcome(() => real.generateKeyPair('ed25519', {}, undefined)))
    expect(outcome(() => shim.generateKeyPair('ed25519'))).toBe(outcome(() => real.generateKeyPair('ed25519')))
    expect(outcome(() => shim.generateKeyPair('rsa', () => {}))).toBe(outcome(() => real.generateKeyPair('rsa', () => {})))
    expect(await callbackOutcome((type, _options, callback) => shim.generateKeyPair(type, callback), 'x25519', undefined, true)).toBe(await callbackOutcome((type, _options, callback) => real.generateKeyPair(type, callback), 'x25519', undefined, true))
  })

  it('calls back later than the call, and once', async () => {
    const calls: string[] = []
    const done = new Promise<void>((resolve) => {
      shim.generateKeyPair('ed25519', {}, () => { calls.push('callback'); setTimeout(resolve, 20) })
    })
    calls.push('after the call')
    await done
    expect(calls).toEqual(['after the call', 'callback'])
  })

  it('is promisified to both keys, as Node does', async () => {
    const promisified = promisify(page.generateKeyPair as never as (...args: unknown[]) => void) as unknown as Anything
    const pair = await promisified('ed25519', {}) as { publicKey: nodeCrypto.KeyObject, privateKey: nodeCrypto.KeyObject }
    expect(Object.keys(pair)).toEqual(['publicKey', 'privateKey'])
    expect(pair.publicKey.type).toBe('public')
    expect(pair.privateKey.type).toBe('private')
    await expect(promisified('ed25519', 5)).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    await expect(promisified('rsa', { modulusLength: 511 })).rejects.toMatchObject({ message: 'error:1C8000AB:Provider routines::key size too small' })
    const realPair = await (promisify(nodeCrypto.generateKeyPair as never as (...args: unknown[]) => void) as unknown as Anything)('ed25519', {}) as object
    expect(Object.keys(realPair)).toEqual(Object.keys(pair))
  })

  it('has the arity Node gives its four functions', () => {
    for (const name of ['generateKey', 'generateKeySync', 'generateKeyPair', 'generateKeyPairSync'] as const) {
      expect([name, shim[name].length, shim[name].name]).toEqual([name, real[name].length, real[name].name])
    }
  })

  it('hands a callback that throws to the process, as Node does', async () => {
    const caught = new Promise<Error>((resolve) => { process.once('uncaughtException', resolve) })
    shim.generateKey('aes', { length: 128 }, () => { throw new Error('from the callback') })
    expect((await caught).message).toBe('from the callback')
  })
})

// ------------------------------------------------------------------------------------------------ the keys

type Jwk = Record<string, string>
const big = (jwk: Jwk, name: string): bigint => bytesToBigInt(fromBase64Url(jwk[name]!))
const inverse = (a: bigint, m: bigint): bigint => { let [r0, r1, s0, s1] = [m, a % m, 0n, 1n]; while (r1 !== 0n) { const q = r0 / r1;[r0, r1] = [r1, r0 - q * r1];[s0, s1] = [s1, s0 - q * s1] } return ((s0 % m) + m) % m }
const gcd = (a: bigint, b: bigint): bigint => b === 0n ? a : gcd(b, a % b)
const bitsOf = (x: bigint): number => x.toString(2).length

/** The arithmetic of an RSA private key, and the properties OpenSSL gives the keys it makes. */
function rsaProblems (jwk: Jwk, bits: number, exponent: number): string[] {
  const [n, e, d, p, q, dp, dq, qi] = ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi'].map((name) => big(jwk, name)) as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint]
  const problems: string[] = []
  const check = (what: string, ok: boolean): void => { if (!ok) problems.push(what) }
  check('n is p * q', n === p * q)
  check(`n has ${bits} bits`, bitsOf(n) === bits)
  check('e is the exponent', e === BigInt(exponent))
  check('p is above q', p > q)
  check('p has the larger half of the bits', bitsOf(p) === Math.ceil(bits / 2) && bitsOf(q) === Math.floor(bits / 2))
  check('the top two bits of p and q are set', (p >> BigInt(bitsOf(p) - 2)) === 3n && (q >> BigInt(bitsOf(q) - 2)) === 3n)
  check('e is coprime to p - 1 and q - 1', gcd(e, p - 1n) === 1n && gcd(e, q - 1n) === 1n)
  const modulus = bits >= 2048 ? (p - 1n) * (q - 1n) / gcd(p - 1n, q - 1n) : (p - 1n) * (q - 1n)
  check('d is the inverse of e', d === inverse(e, modulus))
  check('dp, dq and qi', dp === d % (p - 1n) && dq === d % (q - 1n) && qi === inverse(q, p) && (qi * q) % p === 1n)
  return problems
}

describe('an RSA key', () => {
  it.each([[512, 65_537], [513, 65_537], [600, 17], [1024, 65_537], [1025, 3], [768, 5], [512, 15], [512, 2 ** 32 - 1], [2048, 65_537]])('of %i bits and exponent %i has the properties of the keys OpenSSL makes, and Node takes it', (bits, exponent) => {
    const { privateKey, publicKey } = shim.generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: exponent }) as { privateKey: nodeCrypto.KeyObject, publicKey: nodeCrypto.KeyObject }
    const jwk = privateKey.export({ format: 'jwk' }) as Jwk
    expect(rsaProblems(jwk, bits, exponent)).toEqual([])
    expect([nodeCrypto.checkPrimeSync(big(jwk, 'p')), nodeCrypto.checkPrimeSync(big(jwk, 'q'))]).toEqual([true, true])
    expect(privateKey.asymmetricKeyDetails).toEqual({ modulusLength: bits, publicExponent: BigInt(exponent) })
    expect(publicKey.asymmetricKeyDetails).toEqual({ modulusLength: bits, publicExponent: BigInt(exponent) })
    // Node reads the key from its PEM and signs and decrypts with it, and what it signs the page's public key verifies.
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
    const imported = nodeCrypto.createPrivateKey(pem)
    const signature = nodeCrypto.sign('sha1', Buffer.from('message'), imported)
    expect(nodeCrypto.verify('sha1', Buffer.from('message'), nodeCrypto.createPublicKey(publicKey.export({ format: 'pem', type: 'spki' })), signature)).toBe(true)
    const sealed = nodeCrypto.publicEncrypt({ key: publicKey.export({ format: 'pem', type: 'spki' }), padding: nodeCrypto.constants.RSA_PKCS1_PADDING }, Buffer.from('secret'))
    expect(nodeCrypto.privateDecrypt({ key: imported, padding: nodeCrypto.constants.RSA_PKCS1_PADDING }, sealed).toString()).toBe('secret')
    // And the page's own functions, which take the KeyObject.
    const own = page.createSign('RSA-SHA256').update('message').sign(privateKey as never)
    expect(nodeCrypto.verify('sha256', Buffer.from('message'), imported, own)).toBe(true)
  })

  it('is a different key each time, and the public key is the private key\'s own', () => {
    const a = shim.generateKeyPairSync('rsa', { modulusLength: 512 }) as nodeCrypto.KeyPairKeyObjectResult
    const b = shim.generateKeyPairSync('rsa', { modulusLength: 512 }) as nodeCrypto.KeyPairKeyObjectResult
    expect(a.privateKey.equals(b.privateKey)).toBe(false)
    expect(spki(a.publicKey).equals(spki(nodeCrypto.createPublicKey(a.privateKey.export({ format: 'pem', type: 'pkcs8' }))))).toBe(true)
    expect(a.publicKey.equals(b.publicKey)).toBe(false)
  })

  it('is written in every encoding, and Node reads each one back to the same key', () => {
    const { privateKey, publicKey } = shim.generateKeyPairSync('rsa', { modulusLength: 512 }) as nodeCrypto.KeyPairKeyObjectResult
    const written = shim.generateKeyPairSync('rsa', {
      modulusLength: 512,
      publicKeyEncoding: { type: 'pkcs1', format: 'der' },
      privateKeyEncoding: { type: 'pkcs1', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'pass' }
    }) as { publicKey: Buffer, privateKey: string }
    expect(written.privateKey).toContain('DEK-Info: AES-128-CBC,')
    const pub = nodeCrypto.createPublicKey({ key: written.publicKey, format: 'der', type: 'pkcs1' })
    const priv = nodeCrypto.createPrivateKey({ key: written.privateKey, passphrase: 'pass' })
    expect(spki(pub).equals(spki(nodeCrypto.createPublicKey(priv)))).toBe(true)
    expect(spki(publicKey).equals(spki(nodeCrypto.createPublicKey(privateKey.export({ format: 'pem', type: 'pkcs1' }))))).toBe(true)
    const jwk = shim.generateKeyPairSync('rsa', { modulusLength: 512, privateKeyEncoding: { format: 'jwk' } }) as { privateKey: Jwk }
    expect(Object.keys(jwk.privateKey)).toEqual(['kty', 'n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi'])
    expect(nodeCrypto.createPrivateKey({ key: jwk.privateKey, format: 'jwk' }).asymmetricKeyType).toBe('rsa')
  })
})

describe('the search for primes', () => {
  it('finds a key synchronously and over the platform\'s generator, and finds the same properties either way', async () => {
    expect(rsaProblems(privateJwk(generateRsaSync(512, 65_537)), 512, 65_537)).toEqual([])
    expect(rsaProblems(privateJwk(await generateRsaAsync(1024, 65_537)), 1024, 65_537)).toEqual([])
    expect(rsaProblems(privateJwk(await generateRsaAsync(1024, 3)), 1024, 3)).toEqual([])
  })

  it('falls back to the search where the platform will not generate the key, and gives the event loop back while it does', async () => {
    vi.spyOn(globalThis.crypto.subtle, 'generateKey').mockRejectedValue(new Error('refused'))
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 1)
    const key = await generateRsaAsync(1536, 65_537)
    clearInterval(timer)
    expect(rsaProblems(privateJwk(key), 1536, 65_537)).toEqual([])
    expect(ticks).toBeGreaterThan(0)
  })

  it('does not ask the platform for an exponent it does not take', async () => {
    const generate = vi.spyOn(globalThis.crypto.subtle, 'generateKey')
    await generateRsaAsync(512, 5)
    expect(generate).not.toHaveBeenCalled()
    await generateRsaAsync(512, 65_537)
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('works the exponents of a key from its primes as OpenSSL does: modulo lcm from 2048 bits and modulo phi below', () => {
    const p = 0xf7f6d4a3a8bb4ab5n * 2n ** 192n + 0x4abbn  // not prime: only the arithmetic is looked at
    const q = 0xe123456789abcdefn * 2n ** 192n + 0x25n
    const small = rsaFromPrimes(q, p, 65_537n, 512)
    expect(small.secret.p > small.secret.q).toBe(true)
    expect(small.secret.d).toBe(inverse(65_537n, (p - 1n) * (q - 1n)))
    const large = rsaFromPrimes(p, q, 65_537n, 2048)
    expect(large.secret.d).toBe(inverse(65_537n, (p - 1n) * (q - 1n) / gcd(p - 1n, q - 1n)))
  })
})

function privateJwk (material: ReturnType<typeof generateRsaSync>): Jwk {
  const toUrl = (value: bigint): string => Buffer.from(value.toString(16).padStart(Math.ceil(value.toString(16).length / 2) * 2, '0'), 'hex').toString('base64url')
  const { secret } = material
  return { n: toUrl(material.n), e: toUrl(material.e), d: toUrl(secret.d), p: toUrl(secret.p), q: toUrl(secret.q), dp: toUrl(secret.dp), dq: toUrl(secret.dq), qi: toUrl(secret.qi) }
}

describe('an RSA-PSS key', () => {
  const details = (options: object): unknown => {
    const shimmed = (shim.generateKeyPairSync('rsa-pss', { modulusLength: 512, ...options }) as nodeCrypto.KeyPairKeyObjectResult)
    const realKey = (real.generateKeyPairSync('rsa-pss', { modulusLength: 512, ...options }) as nodeCrypto.KeyPairKeyObjectResult)
    expect(JSON.stringify(shimmed.publicKey.asymmetricKeyDetails, asNumber)).toBe(JSON.stringify(realKey.publicKey.asymmetricKeyDetails, asNumber))
    expect(JSON.stringify(shimmed.privateKey.asymmetricKeyDetails, asNumber)).toBe(JSON.stringify(realKey.privateKey.asymmetricKeyDetails, asNumber))
    return shimmed.privateKey.asymmetricKeyDetails
  }

  it.each([
    [{}], [{ hashAlgorithm: 'sha256' }], [{ mgf1HashAlgorithm: 'sha256' }], [{ hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha384' }], [{ saltLength: 32 }],
    [{ saltLength: 0 }], [{ hashAlgorithm: 'sha512' }], [{ hashAlgorithm: 'SHA-512/256' }], [{ hashAlgorithm: 'RSA-SHA224', saltLength: 9 }], [{ hashAlgorithm: 'sha1' }]
  ])('with %j reports the details Node reports', (options) => { details(options) })

  it('carries the limits in the encoding as Node writes them, and Node reads them back', () => {
    const options = { modulusLength: 1024, hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha512', saltLength: 20 }
    const written = shim.generateKeyPairSync('rsa-pss', { ...options, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'der' } }) as { publicKey: Buffer, privateKey: Buffer }
    const nodeWritten = real.generateKeyPairSync('rsa-pss', { ...options, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'der' } }) as { publicKey: Buffer, privateKey: Buffer }
    // Same framing as Node's: the parameters sit in the same bytes, the key's own numbers differ.
    const marker = Buffer.from('06092a864886f70d01010a', 'hex')
    const params = (bytes: Buffer): string => {
      const der = Buffer.from(bytes)
      const start = der.indexOf(marker)
      return der.subarray(start, start + marker.length + 2 + der[start + marker.length + 1]!).toString('hex')
    }
    expect(params(written.publicKey)).toBe(params(nodeWritten.publicKey))
    expect(params(written.privateKey)).toBe(params(nodeWritten.privateKey))
    const imported = nodeCrypto.createPrivateKey({ key: written.privateKey, format: 'der', type: 'pkcs8' })
    expect(imported.asymmetricKeyDetails).toMatchObject({ hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha512', saltLength: 20 })
  })

  it('signs in Node with PSS padding and the salt the key says, and verifies what Node signs', () => {
    const { privateKey, publicKey } = shim.generateKeyPairSync('rsa-pss', { modulusLength: 1024, hashAlgorithm: 'sha256', saltLength: 20 }) as nodeCrypto.KeyPairKeyObjectResult
    const sign = (key: nodeCrypto.KeyObject): Buffer => nodeCrypto.sign('sha256', Buffer.from('message'), { key, padding: nodeCrypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 20 })
    const imported = nodeCrypto.createPrivateKey(privateKey.export({ format: 'pem', type: 'pkcs8' }))
    const importedPublic = nodeCrypto.createPublicKey(publicKey.export({ format: 'pem', type: 'spki' }))
    expect(nodeCrypto.verify('sha256', Buffer.from('message'), { key: importedPublic, padding: nodeCrypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 20 }, sign(imported))).toBe(true)
    // Node holds a key with limits to them: another digest is refused.
    expect(() => nodeCrypto.sign('sha512', Buffer.from('message'), { key: imported, padding: nodeCrypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 20 })).toThrow()
  })

  it('refuses by name a digest that Node accepts and writes into no key', () => {
    for (const digest of ['md5', 'sha3-256', 'RIPEMD160', 'shake128', 'blake2b512', 'sm3', 'rsa-sha3-512']) {
      expect(() => shim.generateKeyPairSync('rsa-pss', { modulusLength: 512, hashAlgorithm: digest })).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.generateKeyPair' }) as Error)
    }
  })
})

describe('the deprecated names of the RSA-PSS digest options', () => {
  it('print the warning Node prints, once for each call that uses one', () => {
    const warnings = (generate: Anything): unknown[][] => {
      const emit = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
      generate('rsa-pss', { modulusLength: 512, hash: 'sha256', mgf1Hash: 'sha256' })
      generate('rsa-pss', { modulusLength: 512, hashAlgorithm: 'sha256' })
      const calls = emit.mock.calls.map((call) => [...call])
      emit.mockRestore()
      return calls
    }
    expect(warnings(shim.generateKeyPairSync)).toEqual(warnings(real.generateKeyPairSync))
    expect(warnings(shim.generateKeyPairSync)).toEqual([
      ['"options.hash" is deprecated, use "options.hashAlgorithm" instead.', 'DeprecationWarning', 'DEP0154'],
      ['"options.mgf1Hash" is deprecated, use "options.mgf1HashAlgorithm" instead.', 'DeprecationWarning', 'DEP0154']
    ])
  })
})

describe('an EC key', () => {
  it.each(['P-256', 'prime256v1', 'P-384', 'secp384r1', 'P-521', 'secp521r1', 'secp256k1'])('on %s is a point of the curve with its private scalar, and Node derives the same secret with it', (namedCurve) => {
    const mine = shim.generateKeyPairSync('ec', { namedCurve }) as nodeCrypto.KeyPairKeyObjectResult
    const theirs = real.generateKeyPairSync('ec', { namedCurve }) as nodeCrypto.KeyPairKeyObjectResult
    expect(mine.privateKey.asymmetricKeyDetails).toEqual(theirs.privateKey.asymmetricKeyDetails)
    const imported = nodeCrypto.createPrivateKey(mine.privateKey.export({ format: 'pem', type: 'sec1' }))
    // Node derives the public point from the scalar and it is the page's own.
    expect(spki(nodeCrypto.createPublicKey(imported)).equals(spki(mine.publicKey))).toBe(true)
    const left = nodeCrypto.diffieHellman({ privateKey: imported, publicKey: theirs.publicKey })
    const right = nodeCrypto.diffieHellman({ privateKey: theirs.privateKey, publicKey: nodeCrypto.createPublicKey(mine.publicKey.export({ format: 'pem', type: 'spki' })) })
    expect(left.equals(right)).toBe(true)
    const signature = nodeCrypto.sign('sha256', Buffer.from('message'), imported)
    expect(nodeCrypto.verify('sha256', Buffer.from('message'), mine.publicKey.export({ format: 'pem', type: 'spki' }), signature)).toBe(true)
  })

  it('has a private scalar of the size of the curve and a public point in the uncompressed form, whatever the scalar', () => {
    for (const [namedCurve, size] of [['P-256', 32], ['P-384', 48], ['P-521', 66], ['secp256k1', 32]] as const) {
      for (let round = 0; round < 12; round++) {
        const { privateKey } = shim.generateKeyPairSync('ec', { namedCurve }) as nodeCrypto.KeyPairKeyObjectResult
        const jwk = privateKey.export({ format: 'jwk' }) as Jwk
        expect([fromBase64Url(jwk.d!).length, fromBase64Url(jwk.x!).length, fromBase64Url(jwk.y!).length]).toEqual([size, size, size])
      }
    }
  })

  it('draws its scalar from the whole range: the top byte of a P-521 scalar takes values up to 1, never beyond', () => {
    const tops = new Set<number>()
    for (let round = 0; round < 40; round++) {
      const { privateKey } = shim.generateKeyPairSync('ec', { namedCurve: 'P-521' }) as nodeCrypto.KeyPairKeyObjectResult
      tops.add(fromBase64Url((privateKey.export({ format: 'jwk' }) as Jwk).d!)[0]!)
    }
    expect([...tops].every((top) => top <= 1)).toBe(true)
    expect(tops.size).toBe(2)
  })

  it('refuses by name a curve OpenSSL has that this build has not, and explicit parameters', () => {
    for (const namedCurve of ['brainpoolP256r1', 'secp224r1', 'P-224', 'sect163k1', 'SM2']) {
      expect(() => shim.generateKeyPairSync('ec', { namedCurve })).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.generateKeyPair' }) as Error)
    }
    expect(() => shim.generateKeyPairSync('ec', { namedCurve: 'P-256', paramEncoding: 'explicit' })).toThrow(expect.objectContaining({ name: 'OrivonShimError' }) as Error)
  })
})

describe('an Ed25519 and an X25519 key', () => {
  it('signs in Node, and the public key is the one Node derives from the seed', () => {
    const { privateKey, publicKey } = shim.generateKeyPairSync('ed25519') as nodeCrypto.KeyPairKeyObjectResult
    const imported = nodeCrypto.createPrivateKey(privateKey.export({ format: 'pem', type: 'pkcs8' }))
    expect(spki(nodeCrypto.createPublicKey(imported)).equals(spki(publicKey))).toBe(true)
    const signature = nodeCrypto.sign(null, Buffer.from('message'), imported)
    expect(nodeCrypto.verify(null, Buffer.from('message'), publicKey.export({ format: 'pem', type: 'spki' }), signature)).toBe(true)
    expect(publicKey.asymmetricKeyType).toBe('ed25519')
    expect(Object.keys(privateKey.export({ format: 'jwk' }))).toEqual(Object.keys((real.generateKeyPairSync('ed25519') as nodeCrypto.KeyPairKeyObjectResult).privateKey.export({ format: 'jwk' })))
  })

  it('agrees a secret with a key Node made, both ways, and the private key is clamped as OpenSSL clamps it', () => {
    const mine = shim.generateKeyPairSync('x25519') as nodeCrypto.KeyPairKeyObjectResult
    const theirs = real.generateKeyPairSync('x25519') as nodeCrypto.KeyPairKeyObjectResult
    const importedPrivate = nodeCrypto.createPrivateKey(mine.privateKey.export({ format: 'pem', type: 'pkcs8' }))
    const importedPublic = nodeCrypto.createPublicKey(mine.publicKey.export({ format: 'pem', type: 'spki' }))
    expect(nodeCrypto.diffieHellman({ privateKey: importedPrivate, publicKey: theirs.publicKey }).equals(nodeCrypto.diffieHellman({ privateKey: theirs.privateKey, publicKey: importedPublic }))).toBe(true)
    expect(spki(nodeCrypto.createPublicKey(importedPrivate)).equals(spki(importedPublic))).toBe(true)
    for (let round = 0; round < 30; round++) {
      const { privateKey } = shim.generateKeyPairSync('x25519') as nodeCrypto.KeyPairKeyObjectResult
      const scalar = fromBase64Url((privateKey.export({ format: 'jwk' }) as Jwk).d!)
      expect([scalar[0]! & 7, scalar[31]! & 0x80, scalar[31]! & 0x40]).toEqual([0, 0, 0x40])
    }
  })
})

describe('a private key protected by a passphrase', () => {
  it.each(keyTypes)('of type %s is read by Node with the passphrase and only with it', (type, base) => {
    const { privateKey } = shim.generateKeyPairSync(type, { ...base, privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'correct horse' } }) as { privateKey: string }
    expect(privateKey).toContain('-----BEGIN ENCRYPTED PRIVATE KEY-----')
    expect(nodeCrypto.createPrivateKey({ key: privateKey, passphrase: 'correct horse' }).asymmetricKeyType).toBe(type)
    expect(() => nodeCrypto.createPrivateKey({ key: privateKey, passphrase: 'wrong' })).toThrow()
  })

  it('takes its passphrase in an encoding, as buffer bytes and as an ArrayBuffer', () => {
    for (const [passphrase, encoding, given] of [['7879', 'hex', Buffer.from('xy')], [Buffer.from('xy'), undefined, Buffer.from('xy')], [new Uint8Array([120, 121]).buffer, undefined, Buffer.from('xy')]] as const) {
      const { privateKey } = shim.generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-128-cbc', passphrase, encoding } }) as { privateKey: string }
      expect(nodeCrypto.createPrivateKey({ key: privateKey, passphrase: given }).asymmetricKeyType).toBe('ed25519')
    }
  })
})

describe('what the page refuses by name', () => {
  it.each([['dsa', { modulusLength: 1024, divisorLength: 160 }], ['dh', { group: 'modp14' }]])('a key of type %s', (type, options) => {
    expect(() => shim.generateKeyPairSync(type, options)).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.generateKeyPair' }) as Error)
    expect(() => shim.generateKeyPair(type, options, () => {})).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.generateKeyPair' }) as Error)
  })

  it('an RSA key beyond 16384 bits', async () => {
    expect(() => shim.generateKeyPairSync('rsa', { modulusLength: 16_385 })).toThrow(expect.objectContaining({ name: 'OrivonShimError' }) as Error)
    expect(await callbackOutcome(shim.generateKeyPair, 'rsa', { modulusLength: 16_385 }, false)).toContain('OrivonShimError')
  })
})
