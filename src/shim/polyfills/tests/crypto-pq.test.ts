// Ed448, X448, ML-DSA, ML-KEM and SLH-DSA keys of the page's `crypto`, held to Node's own: every encoding byte for byte,
// a key or a signature made by either side used by the other, and Node's class, code and message for a call that fails.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'

type Key = nodeCrypto.KeyObject
type Call = (...args: unknown[]) => any
/** Loosely typed: a case may pass anything, and `@types/node` does not name these members or key types yet. */
type Api = Record<'createPublicKey' | 'createPrivateKey' | 'generateKeyPairSync' | 'sign' | 'verify' | 'encapsulate' | 'decapsulate' | 'diffieHellman' | 'createSign' | 'createVerify', Call>
const shim = page as unknown as Api
const real = nodeCrypto as unknown as Api

const SLH = ['sha2', 'shake'].flatMap((hash) => ['128f', '128s', '192f', '192s', '256f', '256s'].map((size) => `slh-dsa-${hash}-${size}`))
const ML_DSA = ['ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87']
const ML_KEM = ['ml-kem-512', 'ml-kem-768', 'ml-kem-1024']
const TYPES = ['ed448', 'x448', ...ML_DSA, ...ML_KEM, ...SLH]
/** The sets that sign in well under a second here; the rest of SLH-DSA is exercised for its keys. */
const SIGNERS = ['ed448', ...ML_DSA, 'slh-dsa-sha2-128f', 'slh-dsa-shake-128f']

const hex = (value: unknown): string => Buffer.from(value as Uint8Array).toString('hex')
const pairs = new Map(TYPES.map((type) => [type, nodeCrypto.generateKeyPairSync(type as never) as unknown as { publicKey: Key, privateKey: Key }]))
const nodePair = (type: string): { publicKey: Key, privateKey: Key } => pairs.get(type)!
const PEM = { format: 'pem' } as const
const pemOf = (key: Key): string => key.export({ ...PEM, type: key.type === 'public' ? 'spki' : 'pkcs8' } as never) as unknown as string

function outcome (call: () => unknown): string {
  try {
    const value = call()
    return `returns ${value instanceof Uint8Array ? `${value.length} bytes` : typeof value === 'object' ? (value as { asymmetricKeyType?: string }).asymmetricKeyType ?? JSON.stringify(value) : String(value)}`
  } catch (error) {
    return `throws ${(error as Error).constructor.name} ${String((error as { code?: string }).code)} ${(error as Error).message}`
  }
}

describe.each(TYPES)('a %s key', (type) => {
  const theirs = nodePair(type)
  const mine = { publicKey: shim.createPublicKey(pemOf(theirs.publicKey)) as Key, privateKey: shim.createPrivateKey(pemOf(theirs.privateKey)) as Key }

  it('is read from Node\'s PEM and written back as the same bytes', () => {
    for (const half of ['publicKey', 'privateKey'] as const) {
      expect(mine[half].asymmetricKeyType).toBe(type)
      expect(mine[half].asymmetricKeyDetails).toEqual(theirs[half].asymmetricKeyDetails)
      const options = { format: 'der', type: half === 'publicKey' ? 'spki' : 'pkcs8' } as never
      expect(hex(mine[half].export(options))).toBe(hex(theirs[half].export(options)))
      expect(outcome(() => mine[half].export({ format: 'jwk' }))).toBe(outcome(() => theirs[half].export({ format: 'jwk' })))
    }
    expect(mine.publicKey.equals(shim.createPublicKey(mine.privateKey) as Key)).toBe(true)
  })

  it('is generated with keys Node reads', () => {
    const made = shim.generateKeyPairSync(type, { publicKeyEncoding: { format: 'pem', type: 'spki' }, privateKeyEncoding: { format: 'pem', type: 'pkcs8' } }) as { publicKey: string, privateKey: string }
    const read = nodeCrypto.createPrivateKey(made.privateKey)
    expect(read.asymmetricKeyType).toBe(type)
    expect(read.export({ ...PEM, type: 'pkcs8' })).toBe(made.privateKey)
    expect(nodeCrypto.createPublicKey(read).export({ ...PEM, type: 'spki' })).toBe(made.publicKey)
  })

  it('takes a JWK where Node has one', () => {
    let jwk: Record<string, unknown>
    try { jwk = theirs.privateKey.export({ format: 'jwk' }) as Record<string, unknown> } catch { return }
    expect((shim.createPrivateKey({ key: jwk, format: 'jwk' }) as Key).export({ format: 'jwk' })).toEqual(jwk)
    const publicJwk = theirs.publicKey.export({ format: 'jwk' })
    expect((shim.createPublicKey({ key: publicJwk, format: 'jwk' }) as Key).export({ format: 'jwk' })).toEqual(publicJwk)
  })
})

describe.each(SIGNERS)('signatures of %s', (type) => {
  const { publicKey, privateKey } = nodePair(type)
  const data = Buffer.from('a message')
  const context = Buffer.from('a context')

  it('verify across the two, with and without a context', () => {
    for (const options of [{}, { context }]) {
      const mine = shim.sign(null, data, { key: pemOf(privateKey), ...options }) as Buffer
      expect(real.verify(null, data, { key: publicKey, ...options }, mine)).toBe(true)
      const theirs = real.sign(null, data, { key: privateKey, ...options }) as Buffer
      expect(shim.verify(null, data, { key: pemOf(publicKey), ...options }, theirs)).toBe(true)
      expect(mine.length).toBe(theirs.length)
      expect(shim.verify(null, data, { key: pemOf(publicKey), context: Buffer.from('other') }, theirs)).toBe(false)
    }
    expect(shim.verify(null, data, pemOf(publicKey), Buffer.alloc(3))).toBe(false)
  })

  it('fails as Node\'s does', () => {
    const cases: Array<(api: Api, key: Key | string) => unknown> = [
      (api, key) => api.sign('sha256', data, key),
      (api, key) => api.sign(null, data, { key, context: Buffer.alloc(256) }),
      (api, key) => api.sign(null, data, { key, context: 'a' }),
      (api, key) => api.createSign('sha256').update(data).sign(key)
    ]
    for (const call of cases) expect(outcome(() => call(shim, pemOf(privateKey)))).toBe(outcome(() => call(real, privateKey)))
    expect(outcome(() => shim.sign(null, data, pemOf(publicKey)))).toMatch(/^throws /)
  })
})

describe.each([...ML_KEM, 'x448'])('encapsulation with %s', (type) => {
  const { publicKey, privateKey } = nodePair(type)

  it('is decapsulated by the other side', () => {
    const mine = shim.encapsulate(pemOf(publicKey)) as { sharedKey: Buffer, ciphertext: Buffer }
    expect(hex(real.decapsulate(privateKey, mine.ciphertext))).toBe(hex(mine.sharedKey))
    const theirs = real.encapsulate(publicKey) as { sharedKey: Buffer, ciphertext: Buffer }
    expect(hex(shim.decapsulate(pemOf(privateKey), theirs.ciphertext))).toBe(hex(theirs.sharedKey))
    expect([mine.sharedKey.length, mine.ciphertext.length]).toEqual([theirs.sharedKey.length, theirs.ciphertext.length])
  })

  it('fails as Node\'s does for a short ciphertext and a public key', () => {
    expect(outcome(() => shim.decapsulate(pemOf(privateKey), Buffer.alloc(3)))).toBe(outcome(() => real.decapsulate(privateKey, Buffer.alloc(3))))
    const held = shim.createPublicKey(pemOf(publicKey)) as Key
    expect(outcome(() => shim.decapsulate(held, theirCiphertext(publicKey)))).toBe(outcome(() => real.decapsulate(publicKey, theirCiphertext(publicKey))))
  })
})

const theirCiphertext = (key: Key): Buffer => (real.encapsulate(key) as { ciphertext: Buffer }).ciphertext

describe('the keys that only sign, or only agree', () => {
  it.each(['ed448', 'ml-dsa-44', 'slh-dsa-sha2-128f'])('%s has no KEM', (type) => {
    const { publicKey } = nodePair(type)
    expect(outcome(() => shim.encapsulate(pemOf(publicKey)))).toBe(outcome(() => real.encapsulate(publicKey)))
  })

  it.each(['x448', 'ml-kem-768'])('%s does not sign', (type) => {
    const { privateKey } = nodePair(type)
    expect(outcome(() => shim.sign(null, Buffer.from('a'), pemOf(privateKey)))).toBe(outcome(() => real.sign(null, Buffer.from('a'), privateKey)))
  })

  it('X448 agrees with Node, and fails on a point of small order as Node does', () => {
    const { publicKey, privateKey } = nodePair('x448')
    const mine = shim.generateKeyPairSync('x448') as { publicKey: Key, privateKey: Key }
    const shared = shim.diffieHellman({ publicKey: shim.createPublicKey(pemOf(publicKey)), privateKey: mine.privateKey }) as Buffer
    expect(hex(real.diffieHellman({ publicKey: nodeCrypto.createPublicKey(pemOf(mine.publicKey)), privateKey }))).toBe(hex(shared))
    const zero = { key: { kty: 'OKP', crv: 'X448', x: Buffer.alloc(56).toString('base64url') }, format: 'jwk' }
    expect(outcome(() => shim.diffieHellman({ publicKey: shim.createPublicKey(zero), privateKey: mine.privateKey }))).toBe(outcome(() => real.diffieHellman({ publicKey: real.createPublicKey(zero), privateKey })))
  })
})

describe('the PKCS#8 forms of an ML key', () => {
  const seed = nodeCrypto.randomBytes(64)
  const seedOnly = Buffer.concat([Buffer.from('3054020100300b060960864801650304040204428040', 'hex'), seed])
  const full = nodeCrypto.createPrivateKey({ key: seedOnly, format: 'der', type: 'pkcs8' }).export({ format: 'der', type: 'pkcs8' })
  const expandedOnly = Buffer.concat([Buffer.from('30820978020100300b060960864801650304040204820964', 'hex'), Buffer.from('04820960', 'hex'), full.subarray(full.length - 2400)])
  const read = (api: Api, der: Buffer): string => outcome(() => hex((api.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }) as Key).export({ format: 'der', type: 'pkcs8' })))

  it('reads a seed, an expanded key or both, and writes what Node writes', () => {
    for (const der of [seedOnly, full, expandedOnly]) expect(read(shim, der)).toBe(read(real, der))
  })

  it('refuses a pair that disagrees as Node does', () => {
    for (const at of [30, full.length - 1]) {
      const broken = Buffer.from(full)
      broken[at] = broken[at]! ^ 1
      expect(read(shim, broken)).toBe(read(real, broken))
    }
  })

  it('refuses a seed of another length', () => {
    const short = Buffer.from('3034020100300b0609608648016503040402042280' + '20' + '00'.repeat(32), 'hex')
    expect(read(shim, short)).toBe(read(real, short))
  })
})

describe('an AKP JWK', () => {
  const jwk = nodePair('ml-dsa-44').privateKey.export({ format: 'jwk' }) as Record<string, unknown>
  it.each([
    ['no pub', { ...jwk, pub: undefined }],
    ['no alg', { ...jwk, alg: undefined }],
    ['an unknown alg', { ...jwk, alg: 'ML-DSA-99' }],
    ['a KEM alg', { ...jwk, alg: 'ML-KEM-768' }],
    ['a short pub', { ...jwk, pub: 'AAAA' }],
    ['no priv', { ...jwk, priv: undefined }],
    ['a short priv', { ...jwk, priv: 'AAAA' }]
  ])('with %s is answered as Node answers it', (_label, given) => {
    for (const make of ['createPrivateKey', 'createPublicKey'] as const) {
      expect(outcome(() => shim[make]({ key: given, format: 'jwk' }))).toBe(outcome(() => real[make]({ key: given, format: 'jwk' })))
    }
  })
})

describe('key pair options', () => {
  it.each([
    ['ml-kem-512', { publicKeyEncoding: { format: 'jwk' } }],
    ['slh-dsa-sha2-128f', { privateKeyEncoding: { format: 'jwk' } }],
    ['ed448', { publicKeyEncoding: { format: 'pem', type: 'pkcs1' } }],
    ['ml-dsa-44', { privateKeyEncoding: { format: 'pem', type: 'sec1' } }]
  ] as Array<[string, object]>)('%s refuses %o as Node does', (type, options) => {
    expect(outcome(() => shim.generateKeyPairSync(type, options))).toBe(outcome(() => real.generateKeyPairSync(type, options)))
  })
})
