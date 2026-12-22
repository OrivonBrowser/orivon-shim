// The registry's Ed448, X448, ML-DSA and ML-KEM, held to Node's `crypto.subtle`: every format byte for byte, a key,
// signature or ciphertext made by either side used by the other, and Node's `DOMException` for a call that fails. The
// implementations are called as the wrapper calls them, over key records.

import { webcrypto } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import '../curves-pq.js'
import { type AlgorithmImplementation, type KeyPairRecords, type KeyRecord, type ShimKeyFormat, findAlgorithm } from '../registry.js'

/** `@types/node` does not name these algorithms, formats or members yet. */
const subtle = webcrypto.subtle as unknown as Record<string, (...args: any[]) => Promise<any>>
const of = (name: string): Required<AlgorithmImplementation> => findAlgorithm(name)!.implementation as Required<AlgorithmImplementation>

interface Profile { name: string, publicUsages: string[], privateUsages: string[], publicFormats: ShimKeyFormat[], privateFormats: ShimKeyFormat[] }
const signing = { publicUsages: ['verify'], privateUsages: ['sign'] }
const ml = { publicFormats: ['spki', 'raw-public'] as ShimKeyFormat[], privateFormats: ['pkcs8', 'raw-seed'] as ShimKeyFormat[] }
const curve = { publicFormats: ['spki', 'raw', 'raw-public', 'jwk'] as ShimKeyFormat[], privateFormats: ['pkcs8', 'jwk'] as ShimKeyFormat[] }
const DSA: Profile[] = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'].map((name) => ({ name, ...signing, publicFormats: [...ml.publicFormats, 'jwk'], privateFormats: [...ml.privateFormats, 'jwk'] }))
const KEM: Profile[] = ['ML-KEM-512', 'ML-KEM-768', 'ML-KEM-1024'].map((name) => ({ name, publicUsages: ['encapsulateBits', 'encapsulateKey'], privateUsages: ['decapsulateBits', 'decapsulateKey'], ...ml }))
const PROFILES: Profile[] = [{ name: 'Ed448', ...signing, ...curve }, { name: 'X448', publicUsages: [], privateUsages: ['deriveKey', 'deriveBits'], ...curve }, ...DSA, ...KEM]

const bytes = (value: ArrayBuffer | Uint8Array): Uint8Array => new Uint8Array(value as ArrayBuffer)
const plain = (value: unknown): unknown => value instanceof ArrayBuffer || value instanceof Uint8Array ? Buffer.from(bytes(value)).toString('hex') : value
const usagesOf = (profile: Profile): string[] => [...profile.publicUsages, ...profile.privateUsages]

/** A `DOMException`'s name and message, or the value, in one comparable text. */
async function outcome (call: () => unknown): Promise<string> {
  try {
    await call()
    return 'resolves'
  } catch (error) {
    return `${(error as Error).name}: ${(error as Error).message}`
  }
}

async function both (profile: Profile): Promise<{ theirs: { publicKey: webcrypto.CryptoKey, privateKey: webcrypto.CryptoKey }, mine: KeyPairRecords }> {
  const theirs = await subtle['generateKey']!(profile.name, true, usagesOf(profile))
  const exported = async (format: ShimKeyFormat, key: webcrypto.CryptoKey): Promise<any> => {
    const data = await subtle['exportKey']!(format, key)
    return format === 'jwk' ? data : bytes(data)
  }
  const load = async (format: ShimKeyFormat, key: webcrypto.CryptoKey, usages: string[]): Promise<KeyRecord> =>
    await of(profile.name).importKey(format, await exported(format, key), { name: profile.name }, true, usages as KeyUsage[])
  return { theirs, mine: { publicKey: await load('spki', theirs.publicKey, profile.publicUsages), privateKey: await load('pkcs8', theirs.privateKey, profile.privateUsages) } }
}

describe.each(PROFILES)('$name', (profile) => {
  it('imports and exports every format as Node does', async () => {
    const { theirs } = await both(profile)
    for (const half of ['publicKey', 'privateKey'] as const) {
      const formats = half === 'publicKey' ? profile.publicFormats : profile.privateFormats
      const usages = (half === 'publicKey' ? profile.publicUsages : profile.privateUsages) as KeyUsage[]
      for (const from of formats) {
        const data = await subtle['exportKey']!(from, theirs[half])
        const key = await of(profile.name).importKey(from, from === 'jwk' ? data : bytes(data), { name: profile.name }, true, usages)
        expect([key.type, key.usages]).toEqual([theirs[half].type, theirs[half].usages])
        for (const to of formats) {
          expect(plain(await of(profile.name).exportKey(to, key)), `${half} ${from} to ${to}`).toEqual(plain(await subtle['exportKey']!(to, theirs[half])))
        }
      }
    }
  })

  it('refuses the other formats with Node\'s message', async () => {
    const { theirs, mine } = await both(profile)
    const formats: ShimKeyFormat[] = ['raw', 'raw-public', 'raw-seed', 'raw-secret', 'spki', 'pkcs8', 'jwk']
    for (const half of ['publicKey', 'privateKey'] as const) {
      const allowed = half === 'publicKey' ? profile.publicFormats : profile.privateFormats
      for (const format of formats.filter((each) => !allowed.includes(each))) {
        expect(await outcome(() => of(profile.name).exportKey(format, mine[half])), `${half} ${format}`).toBe(await outcome(() => subtle['exportKey']!(format, theirs[half])))
      }
    }
  })

  it('generates keys Node imports, with the usages Node gives them', async () => {
    const made = await of(profile.name).generateKey({ name: profile.name }, false, usagesOf(profile) as KeyUsage[]) as KeyPairRecords
    const theirs = await subtle['generateKey']!(profile.name, false, usagesOf(profile))
    for (const half of ['publicKey', 'privateKey'] as const) {
      expect([made[half].type, made[half].extractable, [...made[half].usages].sort(), made[half].algorithm]).toEqual([theirs[half].type, theirs[half].extractable, [...theirs[half].usages].sort(), theirs[half].algorithm])
    }
    const data = await of(profile.name).exportKey('pkcs8', made.privateKey)
    await subtle['importKey']!('pkcs8', data, profile.name, true, profile.privateUsages)
    const open = await of(profile.name).getPublicKey(made.privateKey, profile.publicUsages as KeyUsage[])
    expect(plain(await of(profile.name).exportKey('spki', open))).toBe(plain(await of(profile.name).exportKey('spki', made.publicKey)))
  })

  it('refuses usages as Node does', async () => {
    const { mine, theirs } = await both(profile)
    for (const usages of [['encrypt'], [], profile.publicUsages]) {
      expect(await outcome(() => of(profile.name).generateKey({ name: profile.name }, true, usages as KeyUsage[])), String(usages)).toBe(await outcome(() => subtle['generateKey']!(profile.name, true, usages)))
    }
    const spki = bytes(await subtle['exportKey']!('spki', theirs.publicKey))
    const pkcs8 = bytes(await subtle['exportKey']!('pkcs8', theirs.privateKey))
    for (const [format, data, usages] of [['spki', spki, ['encrypt']], ['pkcs8', pkcs8, []], ['pkcs8', pkcs8, ['encrypt']], ['spki', new Uint8Array(9), []], ['pkcs8', new Uint8Array(9), profile.privateUsages]] as const) {
      expect(await outcome(() => of(profile.name).importKey(format, data, { name: profile.name }, true, usages as unknown as KeyUsage[])), `${format} ${String(usages)}`).toBe(await outcome(() => subtle['importKey']!(format, data, profile.name, true, usages)))
    }
    expect(await outcome(() => of(profile.name).getPublicKey(mine.publicKey, []))).toBe(await outcome(() => subtle['getPublicKey']!(theirs.publicKey, [])))
  })

  it('refuses a key of another algorithm', async () => {
    const other = await subtle['generateKey']!('Ed25519', true, ['sign', 'verify'])
    const spki = bytes(await subtle['exportKey']!('spki', other.publicKey))
    expect(await outcome(() => of(profile.name).importKey('spki', spki, { name: profile.name }, true, []))).toBe(await outcome(() => subtle['importKey']!('spki', spki, profile.name, true, [])))
  })
})

describe.each([{ name: 'Ed448' }, ...DSA])('a $name JWK', ({ name }) => {
  it('is checked member by member as Node checks it', async () => {
    const theirs = await subtle['generateKey']!(name, true, ['sign', 'verify'])
    const jwk = await subtle['exportKey']!('jwk', theirs.privateKey)
    const variants = [
      { ...jwk, kty: undefined }, { ...jwk, kty: 'RSA' }, { ...jwk, alg: 'other' }, { ...jwk, crv: 'other' }, { ...jwk, use: 'enc' }, { ...jwk, key_ops: ['verify'] },
      { ...jwk, key_ops: ['sign', 'sign'] }, { ...jwk, ext: false }, { ...jwk, x: undefined, pub: undefined }, { ...jwk, x: 'AAAA', pub: 'AAAA' }, { ...jwk, d: 'AAAA', priv: 'AAAA' }
    ]
    for (const given of variants) {
      expect(await outcome(() => of(name).importKey('jwk', given, { name }, true, ['sign'])), JSON.stringify(given).slice(0, 60)).toBe(await outcome(() => subtle['importKey']!('jwk', given, name, true, ['sign'])))
    }
  })
})

describe.each([{ name: 'Ed448' }, ...DSA])('$name signatures', (given) => {
  const profile = PROFILES.find(({ name }) => name === given.name)!
  const data = new TextEncoder().encode('a message')

  it('verify across the two, with a context of up to 255 bytes', async () => {
    const { theirs, mine } = await both(profile)
    for (const context of [undefined, new Uint8Array([1, 2, 3])]) {
      const algorithm = context === undefined ? { name: profile.name } : { name: profile.name, context }
      const signature = await of(profile.name).sign(algorithm, mine.privateKey, data)
      expect(await subtle['verify']!(algorithm, theirs.publicKey, signature, data)).toBe(true)
      const signed = bytes(await subtle['sign']!(algorithm, theirs.privateKey, data))
      expect(await of(profile.name).verify(algorithm, mine.publicKey, signed, data)).toBe(true)
      expect(await of(profile.name).verify(algorithm, mine.publicKey, signed.subarray(1), data)).toBe(false)
    }
    const long = { name: profile.name, context: new Uint8Array(256) }
    expect(await outcome(() => of(profile.name).sign(long, mine.privateKey, data))).toBe(await outcome(() => subtle['sign']!(long, theirs.privateKey, data)))
  })
})

describe('X448 deriveBits', () => {
  it('gives Node\'s bits, cut to any length', async () => {
    const profile = PROFILES[1]!
    const own = await both(profile)
    const other = await both(profile)
    for (const length of [null, 0, 8, 12, 448, 456]) {
      const run = async (call: () => unknown): Promise<unknown> => await outcome(call) === 'resolves' ? plain(await call()) : await outcome(call)
      expect(await run(() => of('X448').deriveBits({ name: 'X448', public: other.mine.publicKey }, own.mine.privateKey, length)), String(length))
        .toEqual(await run(() => subtle['deriveBits']!({ name: 'X448', public: other.theirs.publicKey }, own.theirs.privateKey, length)))
    }
  })
})

describe.each(KEM)('$name encapsulation', (profile) => {
  it('is decapsulated by the other side, and fails as Node\'s does', async () => {
    const { theirs, mine } = await both(profile)
    const made = await of(profile.name).encapsulateBits({ name: profile.name }, mine.publicKey)
    expect(plain(await subtle['decapsulateBits']!(profile.name, theirs.privateKey, made.ciphertext))).toBe(plain(made.sharedKey))
    const given = await subtle['encapsulateBits']!(profile.name, theirs.publicKey)
    expect(plain(await of(profile.name).decapsulateBits({ name: profile.name }, mine.privateKey, bytes(given.ciphertext)))).toBe(plain(given.sharedKey))
    expect(await outcome(() => of(profile.name).decapsulateBits({ name: profile.name }, mine.privateKey, new Uint8Array(5)))).toBe(await outcome(() => subtle['decapsulateBits']!(profile.name, theirs.privateKey, new Uint8Array(5))))
  })
})
