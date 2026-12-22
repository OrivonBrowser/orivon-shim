// `crypto.sign`, `crypto.verify` and `crypto.diffieHellman` of the page, held to Node's own crypto. A signature either side
// makes is verified by the other (RSA PKCS#1 v1.5 and Ed25519 signatures are byte for byte Node's; ECDSA and PSS signatures
// differ by their random nonce and salt, so each is checked by the other side's verify and, for PSS, by the salt length it
// holds); each call that fails, fails with Node's class, code and message, thrown at the call or handed to the callback
// where Node does it there; a shared secret is Node's bytes. Where Node does something the page cannot (X9.31 padding, a
// digest it does not compute, a CryptoKey), the call is refused by name.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { asBigInt, bigIntToBytes, bitStringBytes, childrenOf, parseAsn1 } from '../crypto-asn1.js'
import * as page from '../crypto.js'

/** The members of `crypto` these tests call, loosely typed: a case may pass anything. */
interface Api {
  sign: (algorithm?: unknown, data?: unknown, key?: unknown, callback?: unknown) => Buffer | undefined
  verify: (algorithm?: unknown, data?: unknown, key?: unknown, signature?: unknown, callback?: unknown) => boolean | undefined
  diffieHellman: (options?: unknown, callback?: unknown) => Buffer | undefined
  createPublicKey: (key?: unknown) => nodeCrypto.KeyObject
  createPrivateKey: (key?: unknown) => nodeCrypto.KeyObject
  createSecretKey: (key?: unknown) => nodeCrypto.KeyObject
  constants: { RSA_PKCS1_PADDING: number, RSA_PKCS1_PSS_PADDING: number, RSA_NO_PADDING: number, RSA_PSS_SALTLEN_DIGEST: number, RSA_PSS_SALTLEN_AUTO: number, RSA_PSS_SALTLEN_MAX_SIGN: number }
}
const shim = page as unknown as Api
const real = nodeCrypto as unknown as Api
const hex = (value: Uint8Array): string => Buffer.from(value).toString('hex')

/** What a call gives, or the class, code and message of what it throws, in one comparable text. */
function outcome (call: () => unknown): string {
  try {
    const value = call()
    return `returns ${value instanceof Uint8Array ? hex(value) : JSON.stringify(value)}`
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    return `throws ${(error as Error).constructor.name} ${String(code)} ${message}`
  }
}

/** What the call gives the callback, or hands it as an error, once it has run: `[error, result]` as text, and what the call itself returned. */
async function callbackOutcome (call: (callback: (...args: unknown[]) => void) => unknown): Promise<string> {
  return await new Promise<string>((resolve) => {
    let returned: string
    try {
      returned = JSON.stringify(call((error: unknown, result: unknown) => {
        const failure = error as { code?: string, message: string, library?: string, opensslErrorStack?: string[] } | null
        resolve(`${returned} then ${failure === null ? `ok ${result instanceof Uint8Array ? String(result.length) : JSON.stringify(result)}` : `error ${failure.code === undefined ? 'no code' : failure.code} ${failure.message} ${String(failure.library)} ${JSON.stringify(failure.opensslErrorStack ?? [])}`}`)
      }))
    } catch (error) {
      resolve(`throws ${(error as Error).constructor.name} ${String((error as { code?: string }).code)} ${(error as Error).message}`)
    }
  })
}

const P1363 = 'ieee-p1363'
const d = Buffer.from('hello orivon')

// ---------------------------------------------------------------------------------------------------- the keys

const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
const rsa512 = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 512 })
const rsa2048 = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
/**
 * `rsa`'s private key encrypted with the passphrase 'x', which the wrong passphrase 'y' fails to decrypt. About one fresh
 * encryption in 256 decrypts under 'y' to bytes whose padding happens to be valid, and the key decoder refuses those
 * instead (`ERR_OSSL_UNSUPPORTED`): the one kept is one Node refuses with `ERR_OSSL_BAD_DECRYPT`, and both sides read it.
 */
const rsaEncryptedWithX = ((): string => {
  let pem = ''
  for (let tries = 0; tries < 100; tries += 1) {
    pem = rsa.privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'x' }) as string
    try { nodeCrypto.createPrivateKey({ key: pem, passphrase: 'y' }) } catch (error) { if ((error as { code?: string }).code === 'ERR_OSSL_BAD_DECRYPT') return pem }
  }
  return pem
})()
/** An RSA-PSS pair, which Node's types do not offer these options for. */
const pss = (options: object, modulusLength = 1024): nodeCrypto.KeyPairKeyObjectResult => nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength, ...options } as never) as unknown as nodeCrypto.KeyPairKeyObjectResult
const pssFree = pss({})
const pss256 = pss({ hashAlgorithm: 'sha256', saltLength: 32 })
const pss1 = pss({ hashAlgorithm: 'sha1', mgf1HashAlgorithm: 'sha1', saltLength: 20 })
const pssMixed = pss({ hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha1', saltLength: 10 })
const ec = Object.fromEntries(['P-256', 'P-384', 'P-521', 'secp256k1'].map((namedCurve) => [namedCurve, nodeCrypto.generateKeyPairSync('ec', { namedCurve })]))
const ed = nodeCrypto.generateKeyPairSync('ed25519')
const x = nodeCrypto.generateKeyPairSync('x25519')

const pemOf = (key: nodeCrypto.KeyObject): string => key.export({ format: 'pem', type: key.type === 'private' ? 'pkcs8' : 'spki' }) as string

/** The keys as PEM, so that each side reads its own KeyObject from the same text. */
const pems = {
  rsa: [pemOf(rsa.privateKey), pemOf(rsa.publicKey)],
  rsa512: [pemOf(rsa512.privateKey), pemOf(rsa512.publicKey)],
  rsa2048: [pemOf(rsa2048.privateKey), pemOf(rsa2048.publicKey)],
  pssFree: [pemOf(pssFree.privateKey), pemOf(pssFree.publicKey)],
  pss256: [pemOf(pss256.privateKey), pemOf(pss256.publicKey)],
  pss1: [pemOf(pss1.privateKey), pemOf(pss1.publicKey)],
  pssMixed: [pemOf(pssMixed.privateKey), pemOf(pssMixed.publicKey)],
  p256: [pemOf(ec['P-256']!.privateKey), pemOf(ec['P-256']!.publicKey)],
  p384: [pemOf(ec['P-384']!.privateKey), pemOf(ec['P-384']!.publicKey)],
  p521: [pemOf(ec['P-521']!.privateKey), pemOf(ec['P-521']!.publicKey)],
  k1: [pemOf(ec.secp256k1!.privateKey), pemOf(ec.secp256k1!.publicKey)],
  ed: [pemOf(ed.privateKey), pemOf(ed.publicKey)],
  x: [pemOf(x.privateKey), pemOf(x.publicKey)]
} satisfies Record<string, [string, string]>
type Name = keyof typeof pems

/** A key of the named pair as the side `c` reads it. */
const priv = (c: Api, name: Name): nodeCrypto.KeyObject => c.createPrivateKey(pems[name][0])
const pub = (c: Api, name: Name): nodeCrypto.KeyObject => c.createPublicKey(pems[name][1])

/** Each case runs against Node and against the page; both must give the same outcome. */
function sameAsNode (cases: ReadonlyArray<readonly [string, (c: Api) => unknown]>): void {
  it.each(cases.map(([label, call]) => [label, call] as const))('%s', (_label, call) => {
    expect(outcome(() => call(shim))).toBe(outcome(() => call(real)))
  })
}

// ---------------------------------------------------------------------------------------------------- round trips

const DIGESTS = ['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'ripemd160']

describe('PKCS#1 v1.5 signatures', () => {
  it.each(DIGESTS)('are Node\'s bytes with %s, and each side verifies the other\'s', (digest) => {
    for (const name of ['rsa', 'rsa2048'] as const) {
      const mine = shim.sign(digest, d, priv(shim, name))!
      const theirs = real.sign(digest, d, priv(real, name))!
      expect(hex(mine)).toBe(hex(theirs))
      expect(real.verify(digest, d, pub(real, name), mine)).toBe(true)
      expect(shim.verify(digest, d, pub(shim, name), theirs)).toBe(true)
    }
  })

  it('sign the key\'s default digest, sha256, when none is named', () => {
    expect(hex(shim.sign(null, d, priv(shim, 'rsa'))!)).toBe(hex(real.sign('sha256', d, priv(real, 'rsa'))!))
    expect(hex(shim.sign(undefined, d, priv(shim, 'rsa'))!)).toBe(hex(real.sign(null, d, priv(real, 'rsa'))!))
    expect(shim.verify(null, d, pub(shim, 'rsa'), real.sign('sha256', d, priv(real, 'rsa'))!)).toBe(true)
  })

  it.each(['RSA-SHA256', 'SHA256', 'sha256WithRSAEncryption', 'sha-256', 'rsa-sha256', 'sha2-256'])('take the digest named %s', (name) => {
    expect(hex(shim.sign(name, d, priv(shim, 'rsa'))!)).toBe(hex(real.sign('sha256', d, priv(real, 'rsa'))!))
  })

  it('take the spellings of a digest that Node takes, in any case, and no others', () => {
    const spellings = ['md5', 'RSA-MD5', 'md5WithRSAEncryption', 'ssl3-md5', 'sha1', 'RSA-SHA1', 'RSA-SHA1-2', 'rsa-sha-1', 'SHA-1', 'sha1WithRSAEncryption', 'ssl3-sha1', 'sha224', 'RSA-SHA224', 'sha-224', 'sha2-224', 'sha224WithRSAEncryption', 'RSA-SHA256', 'sha-256', 'sha2-256', 'sha256WithRSAEncryption', 'RSA-SHA384', 'SHA-384', 'sha2-384', 'sha384WithRSAEncryption', 'RSA-SHA512', 'sha-512', 'sha2-512', 'sha512WithRSAEncryption', 'ripemd', 'ripemd160', 'RSA-RIPEMD160', 'rmd160', 'RIPEMD-160', 'ripemd160WithRSA', 'ripemd160WithRSAEncryption', 'sha_256', 'sha-3', 'rsa-sha-256', 'sha2', 'rsa-', 'md5-', 'sha1withrsa']
    for (const spelling of spellings) {
      expect([spelling, outcome(() => shim.sign(spelling, d, priv(shim, 'rsa')))]).toEqual([spelling, outcome(() => real.sign(spelling, d, priv(real, 'rsa')))])
    }
  })

  it('do not verify a changed message, signature, key or digest', () => {
    const signature = real.sign('sha256', d, priv(real, 'rsa'))!
    const flipped = Buffer.from(signature)
    flipped[10] = flipped[10]! ^ 1
    for (const [message, proof, key, digest] of [[Buffer.from('other'), signature, 'rsa', 'sha256'], [d, flipped, 'rsa', 'sha256'], [d, signature, 'rsa2048', 'sha256'], [d, signature, 'rsa', 'sha512'], [d, signature.subarray(1), 'rsa', 'sha256'], [d, Buffer.alloc(0), 'rsa', 'sha256'], [d, Buffer.concat([signature, signature]), 'rsa', 'sha256']] as const) {
      expect(shim.verify(digest, message, pub(shim, key), proof)).toBe(false)
      expect(real.verify(digest, message, pub(real, key), proof)).toBe(false)
    }
  })

  it('verify with a private key, a certificate-free PEM, a DER and a JWK', () => {
    const signature = shim.sign('sha256', d, priv(shim, 'rsa'))!
    const publicDer = rsa.publicKey.export({ format: 'der', type: 'spki' })
    const privateDer = rsa.privateKey.export({ format: 'der', type: 'pkcs8' })
    for (const key of [pems.rsa[0], pems.rsa[1], { key: publicDer, format: 'der', type: 'spki' }, { key: rsa.publicKey.export({ format: 'der', type: 'pkcs1' }), format: 'der', type: 'pkcs1' }, { key: privateDer, format: 'der', type: 'pkcs8' }, { key: rsa.publicKey.export({ format: 'jwk' }), format: 'jwk' }, { key: priv(shim, 'rsa') }, { key: pub(shim, 'rsa'), padding: 1 }]) {
      expect(shim.verify('sha256', d, key, signature)).toBe(true)
    }
    for (const key of [pems.rsa[0], { key: privateDer, format: 'der', type: 'pkcs8' }, { key: rsa.privateKey.export({ format: 'jwk' }), format: 'jwk' }, { key: pems.rsa[0], padding: 1 }]) {
      expect(hex(shim.sign('sha256', d, key)!)).toBe(hex(signature))
    }
  })

  it('take data as a string, an ArrayBuffer, any view, and an empty one', () => {
    for (const data of ['hello', new Uint8Array(d).buffer, new Uint16Array(4), new DataView(new ArrayBuffer(5)), Buffer.alloc(0)]) {
      expect(hex(shim.sign('sha256', data, priv(shim, 'rsa'))!)).toBe(hex(real.sign('sha256', data, priv(real, 'rsa'))!))
    }
  })
})

describe('RSA-PSS signatures', () => {
  const PSS = nodeCrypto.constants.RSA_PKCS1_PSS_PADDING

  it.each(['sha1', 'sha256', 'sha384', 'sha512'])('verify across the two sides with %s and a salt length of each kind', (digest) => {
    for (const saltLength of [undefined, 0, 10, 20, nodeCrypto.constants.RSA_PSS_SALTLEN_DIGEST, nodeCrypto.constants.RSA_PSS_SALTLEN_MAX_SIGN, -3, -4]) {
      const options = { padding: PSS, saltLength }
      // A salt a key this size cannot hold is no signature in Node, and none here.
      const fits = outcome(() => real.sign(digest, d, { key: priv(real, 'rsa'), ...options })?.length)
      expect(outcome(() => shim.sign(digest, d, { key: priv(shim, 'rsa'), ...options })?.length)).toBe(fits)
      if (fits.startsWith('throws')) continue
      const mine = shim.sign(digest, d, { key: priv(shim, 'rsa'), ...options })!
      const theirs = real.sign(digest, d, { key: priv(real, 'rsa'), ...options })!
      expect(mine.length).toBe(128)
      const asked = saltLength !== undefined && saltLength >= 0 ? { padding: PSS, saltLength } : { padding: PSS, saltLength: nodeCrypto.constants.RSA_PSS_SALTLEN_AUTO }
      expect(real.verify(digest, d, { key: pub(real, 'rsa'), ...asked }, mine)).toBe(true)
      expect(shim.verify(digest, d, { key: pub(shim, 'rsa'), ...asked }, theirs)).toBe(true)
      expect(shim.verify(digest, d, { key: pub(shim, 'rsa'), ...asked }, mine)).toBe(true)
      expect(shim.verify(digest, Buffer.from('other'), { key: pub(shim, 'rsa'), ...asked }, mine)).toBe(false)
    }
  })

  it('differ from one signature to the next, by the salt', () => {
    const options = { key: priv(shim, 'rsa'), padding: PSS }
    expect(hex(shim.sign('sha256', d, options)!)).not.toBe(hex(shim.sign('sha256', d, options)!))
  })

  it('with a salt of zero are Node\'s bytes', () => {
    const options = { padding: PSS, saltLength: 0 }
    expect(hex(shim.sign('sha256', d, { key: priv(shim, 'rsa'), ...options })!)).toBe(hex(real.sign('sha256', d, { key: priv(real, 'rsa'), ...options })!))
  })

  it.each([1025, 1031, 1032])('are Node\'s to verify, and verify Node\'s, with a modulus of %i bits', (modulusLength) => {
    const odd = nodeCrypto.generateKeyPairSync('rsa', { modulusLength })
    const mine = { private: shim.createPrivateKey(odd.privateKey.export({ format: 'pem', type: 'pkcs8' })), public: shim.createPublicKey(odd.publicKey.export({ format: 'pem', type: 'spki' })) }
    for (const options of [{}, { padding: PSS, saltLength: 20 }, { padding: PSS, saltLength: nodeCrypto.constants.RSA_PSS_SALTLEN_MAX_SIGN }, { padding: PSS }]) {
      const asked = options.saltLength === undefined || options.saltLength < 0 ? { ...options, saltLength: nodeCrypto.constants.RSA_PSS_SALTLEN_AUTO } : options
      expect(real.verify('sha256', d, { key: odd.publicKey, ...asked }, shim.sign('sha256', d, { key: mine.private, ...options })!)).toBe(true)
      expect(shim.verify('sha256', d, { key: mine.public, ...asked }, real.sign('sha256', d, { key: odd.privateKey, ...options })!)).toBe(true)
    }
  })

  it('are made by a key that is an rsa-pss key with the padding of the key, and by one without parameters', () => {
    for (const name of ['pssFree', 'pss256', 'pss1', 'pssMixed'] as const) {
      const mine = shim.sign(null, d, priv(shim, name))!
      expect(real.verify(null, d, pub(real, name), mine)).toBe(true)
      expect(shim.verify(null, d, pub(shim, name), real.sign(null, d, priv(real, name))!)).toBe(true)
    }
  })
})

describe.each([['P-256', 'p256', 64], ['P-384', 'p384', 96], ['P-521', 'p521', 132], ['secp256k1', 'k1', 64]] as const)('ECDSA signatures on %s', (_curve, name, size) => {
  it.each(DIGESTS)('verify across the two sides with %s, in DER and in IEEE P1363', (digest) => {
    for (const dsaEncoding of ['der', P1363] as const) {
      const mine = shim.sign(digest, d, { key: priv(shim, name), dsaEncoding })!
      const theirs = real.sign(digest, d, { key: priv(real, name), dsaEncoding })!
      if (dsaEncoding === P1363) expect([mine.length, theirs.length]).toEqual([size, size])
      expect(real.verify(digest, d, { key: pub(real, name), dsaEncoding }, mine)).toBe(true)
      expect(shim.verify(digest, d, { key: pub(shim, name), dsaEncoding }, theirs)).toBe(true)
      expect(shim.verify(digest, d, { key: pub(shim, name), dsaEncoding }, mine)).toBe(true)
      expect(shim.verify(digest, Buffer.from('other'), { key: pub(shim, name), dsaEncoding }, mine)).toBe(false)
    }
  })

  it('take no digest as sha256, and give a different signature each time', () => {
    const mine = shim.sign(null, d, priv(shim, name))!
    expect(real.verify('sha256', d, pub(real, name), mine)).toBe(true)
    expect(hex(shim.sign(null, d, priv(shim, name))!)).not.toBe(hex(mine))
  })

  it('do not verify in the other encoding, with a part out of range, trailing bytes or a wrong length', () => {
    const der = shim.sign('sha256', d, priv(shim, name))!
    const p1363 = shim.sign('sha256', d, { key: priv(shim, name), dsaEncoding: P1363 })!
    const key = pub(shim, name)
    const nodeKey = pub(real, name)
    const cases: Array<readonly [unknown, Uint8Array]> = [
      [key, p1363], [{ key, dsaEncoding: P1363 }, der], [key, Buffer.concat([der, Buffer.alloc(1)])], [key, der.subarray(0, der.length - 1)], [key, Buffer.from('garbage')],
      [key, Buffer.alloc(0)], [{ key, dsaEncoding: P1363 }, Buffer.alloc(size)], [{ key, dsaEncoding: P1363 }, Buffer.alloc(size, 0xff)], [{ key, dsaEncoding: P1363 }, p1363.subarray(1)],
      [key, Buffer.from('3006020100020100', 'hex')]
    ]
    for (const [asked, signature] of cases) {
      const theirs = asked === key ? nodeKey : { key: nodeKey, dsaEncoding: P1363 }
      expect(shim.verify('sha256', d, asked, signature)).toBe(real.verify('sha256', d, theirs, signature))
      expect(shim.verify('sha256', d, asked, signature)).toBe(false)
    }
  })

  it('do not verify under another key of the same curve', () => {
    const other = nodeCrypto.generateKeyPairSync('ec', { namedCurve: _curve })
    expect(shim.verify('sha256', d, other.publicKey.export({ format: 'pem', type: 'spki' }), shim.sign('sha256', d, priv(shim, name))!)).toBe(false)
  })
})

describe('Ed25519 signatures', () => {
  it('are Node\'s bytes, for several messages, and each side verifies the other\'s', () => {
    for (const data of [Buffer.alloc(0), d, Buffer.alloc(1000, 7), 'text']) {
      const mine = shim.sign(null, data, priv(shim, 'ed'))!
      expect(hex(mine)).toBe(hex(real.sign(null, data, priv(real, 'ed'))!))
      expect(real.verify(null, data, pub(real, 'ed'), mine)).toBe(true)
      expect(shim.verify(undefined, data, pub(shim, 'ed'), mine)).toBe(true)
    }
  })

  it('do not verify a changed message, signature or key, an S not below the group order, or a wrong length', () => {
    const signature = shim.sign(null, d, priv(shim, 'ed'))!
    const flipped = Buffer.from(signature)
    flipped[3] = flipped[3]! ^ 1
    const big = Buffer.from(signature)
    big.fill(0xff, 32)
    const other = nodeCrypto.generateKeyPairSync('ed25519')
    for (const [message, proof, key] of [[Buffer.from('other'), signature, ed.publicKey], [d, flipped, ed.publicKey], [d, big, ed.publicKey], [d, signature.subarray(1), ed.publicKey], [d, Buffer.alloc(64), ed.publicKey], [d, signature, other.publicKey]] as const) {
      expect(shim.verify(null, message, shim.createPublicKey(key.export({ format: 'pem', type: 'spki' })), proof)).toBe(false)
      expect(real.verify(null, message, key, proof)).toBe(false)
    }
  })

  it('verify with the private key, and with a JWK and a DER', () => {
    const signature = real.sign(null, d, priv(real, 'ed'))!
    for (const key of [priv(shim, 'ed'), { key: ed.publicKey.export({ format: 'jwk' }), format: 'jwk' }, { key: ed.publicKey.export({ format: 'der', type: 'spki' }), format: 'der', type: 'spki' }]) {
      expect(shim.verify(null, d, key, signature)).toBe(true)
    }
  })

  it('take the RFC 8032 vectors', () => {
    const seed = Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex')
    const key = shim.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: 'ZGYEKwEzyOd9QkvEBpkCHhCZ4Aq5eUaV2gWuGobcAk8' }, format: 'jwk' })
    expect(hex(shim.sign(null, Buffer.alloc(0), key)!)).toBe('e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b')
  })
})

describe('the callback form', () => {
  it('signs and verifies after the call has returned, with a null error', async () => {
    const outcomes = await Promise.all([shim, real].map(async (c) => [
      await callbackOutcome((cb) => c.sign('sha256', d, priv(c, 'rsa'), cb)),
      await callbackOutcome((cb) => c.verify('sha256', d, pub(c, 'rsa'), real.sign('sha256', d, priv(real, 'rsa'))!, cb)),
      await callbackOutcome((cb) => c.verify('sha256', d, pub(c, 'rsa'), Buffer.alloc(3), cb)),
      await callbackOutcome((cb) => c.sign(null, d, priv(c, 'ed'), cb)),
      await callbackOutcome((cb) => c.sign(null, d, priv(c, 'p256'), (error: unknown, signature: Buffer) => { cb(error, signature.length > 60) }))
    ]))
    expect(outcomes[0]).toEqual(outcomes[1])
  })

  it('hands the failure of a job to the callback without a code, and throws the failure of an argument at the call', async () => {
    const cases: ReadonlyArray<(c: Api, cb: (...args: unknown[]) => void) => unknown> = [
      (c, cb) => c.sign('sha256', d, priv(c, 'ed'), cb),
      (c, cb) => c.sign('sha256', d, priv(c, 'x'), cb),
      (c, cb) => c.verify('sha256', d, pub(c, 'x'), Buffer.alloc(1), cb),
      (c, cb) => c.sign('sha256', d, { key: priv(c, 'rsa'), padding: 99 }, cb),
      (c, cb) => c.sign('sha256', d, { key: priv(c, 'rsa'), padding: c.constants.RSA_PKCS1_PSS_PADDING, saltLength: 200 }, cb),
      (c, cb) => c.sign('sha256', d, { key: priv(c, 'rsa'), context: Buffer.from('x') }, cb),
      (c, cb) => c.sign('sha256', d, priv(c, 'pss256'), cb),
      (c, cb) => c.sign('sha384', d, priv(c, 'pss256'), cb),
      (c, cb) => c.sign('foo', d, priv(c, 'rsa'), cb),
      (c, cb) => c.sign('sha256', d, 'garbage', cb),
      (c, cb) => c.sign('sha256', d, pub(c, 'rsa'), cb),
      (c, cb) => c.sign('sha256', d, null, cb),
      (c, cb) => c.verify('sha256', d, pub(c, 'rsa'), Buffer.alloc(1), 5),
      (c, cb) => c.verify('foo', d, pub(c, 'rsa'), Buffer.alloc(1), cb),
      (c, cb) => c.diffieHellman({ privateKey: priv(c, 'p256'), publicKey: pub(c, 'p384') }, cb),
      (c, cb) => c.diffieHellman({ privateKey: priv(c, 'ed'), publicKey: pub(c, 'ed') }, cb)
    ]
    for (const [at, call] of cases.entries()) {
      expect([at, await callbackOutcome((cb) => call(shim, cb))]).toEqual([at, await callbackOutcome((cb) => call(real, cb))])
    }
  })

  it('runs the callback after the code that made the call', async () => {
    const order: string[] = []
    await new Promise<void>((resolve) => { shim.sign('sha256', d, priv(shim, 'rsa'), () => { order.push('callback'); resolve() }); order.push('after the call') })
    expect(order).toEqual(['after the call', 'callback'])
  })
})

// ---------------------------------------------------------------------------------------------------- the errors

describe('the arguments of sign', () => {
  sameAsNode([
    ['wants a string for the algorithm', (c) => c.sign(5, d, priv(c, 'rsa'))],
    ['takes no algorithm for an RSA key', (c) => c.sign(undefined, d, priv(c, 'rsa'))],
    ['wants a function for the callback', (c) => c.sign('sha256', d, priv(c, 'rsa'), 5)],
    ['takes no null callback', (c) => c.sign('sha256', d, priv(c, 'rsa'), null)],
    ['wants data', (c) => c.sign('sha256', undefined, priv(c, 'rsa'))],
    ['wants no number for data', (c) => c.sign('sha256', 5, priv(c, 'rsa'))],
    ['wants a key', (c) => c.sign('sha256', d)],
    ['wants a key that is not null', (c) => c.sign('sha256', d, null)],
    ['wants a key that is not zero', (c) => c.sign('sha256', d, 0)],
    ['wants a key that is not an empty string', (c) => c.sign('sha256', d, '')],
    ['wants no number for a key', (c) => c.sign('sha256', d, 5)],
    ['wants no boolean for a key', (c) => c.sign('sha256', d, true)],
    ['wants a key in an object', (c) => c.sign('sha256', d, {})],
    ['wants no number for the key of an object', (c) => c.sign('sha256', d, { key: 5 })],
    ['wants an object for the JWK of an object', (c) => c.sign('sha256', d, { key: 'a', format: 'jwk' })],
    ['wants a private key', (c) => c.sign('sha256', d, pub(c, 'rsa'))],
    ['wants no secret key', (c) => c.sign('sha256', d, c.createSecretKey(Buffer.from('a')))],
    ['wants a private key in an object too', (c) => c.sign('sha256', d, { key: pub(c, 'rsa') })],
    ['wants no public PEM', (c) => c.sign('sha256', d, pems.rsa[1])],
    ['wants no garbage PEM', (c) => c.sign('sha256', d, 'garbage')],
    ['wants no DER as a PEM', (c) => c.sign('sha256', d, rsa.privateKey.export({ type: 'pkcs8', format: 'der' }))],
    ['wants the type of a DER', (c) => c.sign('sha256', d, { key: rsa.privateKey.export({ type: 'pkcs8', format: 'der' }), format: 'der' })],
    ['takes a DER with its type', (c) => c.sign('sha256', d, { key: rsa.privateKey.export({ type: 'pkcs8', format: 'der' }), format: 'der', type: 'pkcs8' })],
    ['takes a private JWK', (c) => c.sign('sha256', d, { key: rsa.privateKey.export({ format: 'jwk' }), format: 'jwk' })],
    ['wants more than a public JWK', (c) => c.sign('sha256', d, { key: rsa.publicKey.export({ format: 'jwk' }), format: 'jwk' })],
    ['wants a format it knows', (c) => c.sign('sha256', d, { key: 'a', format: 'x' })],
    ['wants a type it knows', (c) => c.sign('sha256', d, { key: 'a', format: 'pem', type: 'x' })],
    ['wants no spki for a private key', (c) => c.sign('sha256', d, { key: rsa.publicKey.export({ type: 'spki', format: 'der' }), format: 'der', type: 'spki' })],
    ['takes the passphrase of an encrypted key', (c) => c.sign('sha256', d, { key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'x' }), passphrase: 'x' })],
    ['wants the passphrase of an encrypted key', (c) => c.sign('sha256', d, rsa.privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'x' }))],
    ['wants the right passphrase', (c) => c.sign('sha256', d, { key: rsaEncryptedWithX, passphrase: 'y' })],
    ['wants a passphrase that is a string or a buffer', (c) => c.sign('sha256', d, { key: pems.rsa[0], passphrase: 5 })],
    ['ignores a passphrase it does not need', (c) => c.sign('sha256', d, { key: pems.rsa[0], passphrase: 'abc' })],
    ['wants a digest that exists', (c) => c.sign('foo', d, priv(c, 'rsa'))],
    ['wants no empty digest', (c) => c.sign('', d, priv(c, 'rsa'))],
    ['wants a digest that exists before it reads a garbage key', (c) => c.sign('foo', d, 'garbage')],
    ['reads the key before the digest', (c) => c.sign('foo', d, pub(c, 'rsa'))],
    ['wants the integers of padding and saltLength', (c) => [1.5, 'a', 2 ** 31, null].map((padding) => outcome(() => c.sign('sha256', d, { key: priv(c, 'rsa'), padding })))],
    ['wants the integer of saltLength', (c) => [-1.5, 'a', 2 ** 31, null].map((saltLength) => outcome(() => c.sign('sha256', d, { key: priv(c, 'rsa'), saltLength })))],
    ['wants a dsaEncoding it knows', (c) => ['x', null, 5, 'DER'].map((dsaEncoding) => outcome(() => c.sign('sha256', d, { key: priv(c, 'p256'), dsaEncoding })))],
    ['wants context to be bytes', (c) => c.sign(null, d, { key: priv(c, 'ed'), context: 'x' })],
    ['takes no context but an empty one', (c) => [outcome(() => c.sign(null, d, { key: priv(c, 'ed'), context: Buffer.alloc(0) })?.length), outcome(() => c.sign(null, d, { key: priv(c, 'ed'), context: Buffer.from('x') })), outcome(() => c.sign('sha256', d, { key: priv(c, 'p256'), context: Buffer.from('x') })?.length), outcome(() => c.sign('sha256', d, { key: priv(c, 'rsa'), context: Buffer.from('x') }))]]
  ])
})

describe('the arguments of verify', () => {
  const signature = real.sign('sha256', d, priv(real, 'rsa'))!
  sameAsNode([
    ['wants a string for the algorithm', (c) => c.verify(5, d, pub(c, 'rsa'), signature)],
    ['wants a function for the callback', (c) => c.verify('sha256', d, pub(c, 'rsa'), signature, 5)],
    ['takes a string for data', (c) => c.verify('sha256', 'hello orivon', pub(c, 'rsa'), signature)],
    ['wants no ArrayBuffer for data', (c) => c.verify('sha256', new ArrayBuffer(3), pub(c, 'rsa'), signature)],
    ['wants data', (c) => c.verify('sha256', undefined, pub(c, 'rsa'), signature)],
    ['wants no string for the signature', (c) => c.verify('sha256', d, pub(c, 'rsa'), 'abc')],
    ['wants a signature', (c) => c.verify('sha256', d, pub(c, 'rsa'))],
    ['wants no ArrayBuffer for the signature', (c) => c.verify('sha256', d, pub(c, 'rsa'), new ArrayBuffer(3))],
    ['takes a DataView for the signature', (c) => c.verify('sha256', d, pub(c, 'rsa'), new DataView(signature.buffer, signature.byteOffset, signature.length))],
    ['wants a key', (c) => c.verify('sha256', d, undefined, signature)],
    ['wants a key that is not null', (c) => c.verify('sha256', d, null, signature)],
    ['wants no number as a key', (c) => c.verify('sha256', d, 0, signature)],
    ['wants no empty string as a key', (c) => c.verify('sha256', d, '', signature)],
    ['wants no garbage PEM', (c) => c.verify('sha256', d, 'garbage', signature)],
    ['wants no secret key', (c) => c.verify('sha256', d, c.createSecretKey(Buffer.from('a')), signature)],
    ['takes a private key', (c) => c.verify('sha256', d, priv(c, 'rsa'), signature)],
    ['wants a digest that exists', (c) => c.verify('foo', d, pub(c, 'rsa'), signature)],
    ['takes a different digest as a bad signature', (c) => c.verify('sha512', d, pub(c, 'rsa'), signature)],
    ['takes a key of another type as a bad signature', (c) => c.verify('sha256', d, pub(c, 'p256'), signature)],
    ['takes a signature of another type as a bad one', (c) => c.verify('sha256', d, pub(c, 'rsa'), c.sign('sha256', d, priv(c, 'p256'))!.subarray(0, 40))],
    ['wants the integers of padding and saltLength', (c) => [1.5, 'a', null].map((padding) => outcome(() => c.verify('sha256', d, { key: pub(c, 'rsa'), padding }, signature)))],
    ['wants a dsaEncoding it knows', (c) => outcome(() => c.verify('sha256', d, { key: pub(c, 'p256'), dsaEncoding: 'x' }, signature))],
    ['takes a dsaEncoding for an RSA key as nothing', (c) => c.verify('sha256', d, { key: pub(c, 'rsa'), dsaEncoding: P1363 }, signature)],
    ['wants context to be bytes', (c) => c.verify(null, d, { key: pub(c, 'ed'), context: 'x' }, signature)],
    ['takes an empty context and refuses another', (c) => [outcome(() => c.verify(null, d, { key: pub(c, 'ed'), context: Buffer.alloc(0) }, c.sign(null, d, priv(c, 'ed'))!)), outcome(() => c.verify(null, d, { key: pub(c, 'ed'), context: Buffer.from('x') }, c.sign(null, d, priv(c, 'ed'))!))]],
    ['takes a certificate for a key', (c) => c.verify('sha256', d, CERTIFICATE, signature)]
  ])
})

const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBgjCCASmgAwIBAgIUWKbykFbJiFQWcpF5EpHACudnq8AwCgYIKoZIzj0EAwIw
FjEUMBIGA1UEAwwLb3Jpdm9uLXRlc3QwIBcNMjYxMjE5MTM1MjE3WhgPMjEyNjEx
MjUxMzUyMTdaMBYxFDASBgNVBAMMC29yaXZvbi10ZXN0MFkwEwYHKoZIzj0CAQYI
KoZIzj0DAQcDQgAEA+dXTJ1lDStmptGIEuYYh7ESyXl3QPeAhHyelQ581a3jv4LC
Q3WVk83gz8Vc2BUm3IxUqYFJlKTvzflmuIkmsaNTMFEwHQYDVR0OBBYEFBlQ6hNY
yxEsd96/brlYHeYDBjmtMB8GA1UdIwQYMBaAFBlQ6hNYyxEsd96/brlYHeYDBjmt
MA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgZfqMwHaFurXZL1Fc
RmGpjDd0H+p4AcoRDg3GtnZf0XcCIAfrgtdc7CwVO2ivLtnvMBoFz/NDSSOBpaaT
maIu7cxG
-----END CERTIFICATE-----`

describe('the keys that cannot sign, and the digests', () => {
  sameAsNode([
    ['an x25519 key cannot sign', (c) => c.sign(null, d, priv(c, 'x'))],
    ['an x25519 key cannot sign with a digest', (c) => c.sign('sha256', d, priv(c, 'x'))],
    ['an x25519 key cannot verify', (c) => c.verify(null, d, pub(c, 'x'), Buffer.alloc(64))],
    ['an Ed25519 key takes no digest to sign', (c) => c.sign('sha256', d, priv(c, 'ed'))],
    ['an Ed25519 key takes no digest to verify', (c) => c.verify('sha256', d, pub(c, 'ed'), Buffer.alloc(64))],
    ['an Ed25519 key takes no digest even a wrong one to verify', (c) => c.verify('foo', d, pub(c, 'ed'), Buffer.alloc(64))],
    ['an RSA key too short for the digest', (c) => c.sign('sha512', d, priv(c, 'rsa512'))],
    ['an RSA key too short for the digest, sha384', (c) => c.sign('sha384', d, priv(c, 'rsa512'))],
    ['an RSA key short enough', (c) => c.sign('sha256', d, priv(c, 'rsa512'))],
    ['an RSA key too short for the digest verifies nothing', (c) => c.verify('sha512', d, pub(c, 'rsa512'), Buffer.alloc(64))],
    ['a digest of a name with trailing letters', (c) => c.sign('sha2560', d, priv(c, 'rsa'))],
    ['a digest that is a DSA name', (c) => c.sign('DSA', d, priv(c, 'rsa'))]
  ])
})

describe('the digests of createHash in a signature', () => {
  const NAMES = [
    'sha3-224', 'sha3-256', 'RSA-SHA3-384', 'id-rsassa-pkcs1-v1_5-with-sha3-512', 'sha512-224', 'RSA-SHA512/256', 'sha512-224WithRSAEncryption',
    'sm3', 'RSA-SM3', 'md5-sha1', 'blake2b512', 'blake2s256'
  ]

  it.each(NAMES)('%s signs and verifies as Node does, or fails with Node\'s error', (name) => {
    for (const [key, options] of [['p256', {}], ['rsa', {}], ['rsa', { padding: 6 }]] as const) {
      const made = outcome(() => shim.sign(name, d, { key: priv(shim, key), ...options }))
      const node = outcome(() => real.sign(name, d, { key: priv(real, key), ...options }))
      // An ECDSA or PSS signature has a nonce or salt of its own, so each side verifies the other's.
      if (made.startsWith('returns') || node.startsWith('returns')) {
        const ours = shim.sign(name, d, { key: priv(shim, key), ...options })
        const theirs = real.sign(name, d, { key: priv(real, key), ...options })
        expect(real.verify(name, d, { key: pub(real, key), ...options }, ours), `${key} ${name}`).toBe(true)
        expect(shim.verify(name, d, { key: pub(shim, key), ...options }, theirs), `${key} ${name}`).toBe(true)
        if (key === 'rsa' && !('padding' in options)) expect(made).toBe(node)
      } else expect(made, `${key} ${name}`).toBe(node)
    }
  })

  it.each(['shake128', 'shake256'])('%s fails with Node\'s error', (name) => {
    for (const key of ['p256', 'rsa'] as const) {
      expect(outcome(() => shim.sign(name, d, priv(shim, key)))).toBe(outcome(() => real.sign(name, d, priv(real, key))))
      expect(outcome(() => shim.verify(name, d, pub(shim, key), Buffer.alloc(1)))).toBe(outcome(() => real.verify(name, d, pub(real, key), Buffer.alloc(1))))
    }
  })

  it.each(['md4', 'whirlpool'])('%s is refused by name', (name) => {
    expect(() => shim.sign(name, d, priv(shim, 'p256'))).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.sign' }))
    expect(() => shim.verify(name, d, pub(shim, 'p256'), Buffer.alloc(1))).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.verify' }))
  })

  it('X9.31 padding and a CryptoKey are refused by name', () => {
    expect(() => shim.sign('sha256', d, { key: priv(shim, 'rsa'), padding: 5 })).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.sign' }))
    expect(() => shim.verify('sha256', d, { key: pub(shim, 'rsa'), padding: 5 }, Buffer.alloc(128))).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.verify' }))
    // With a callback the refusal is still at the call, and a key that is an rsa-pss key is Node's error, not a refusal.
    expect(() => shim.sign('sha256', d, { key: priv(shim, 'rsa'), padding: 5 }, () => {})).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.sign' }))
    expect(outcome(() => shim.sign('sha256', d, { key: priv(shim, 'pssFree'), padding: 5 }))).toBe(outcome(() => real.sign('sha256', d, { key: priv(real, 'pssFree'), padding: 5 })))
  })
})

describe('the options a key is read with', () => {
  const der = rsa.privateKey.export({ type: 'pkcs8', format: 'der' })
  sameAsNode([
    ['a PEM that names a type Node does not know', (c) => c.createPrivateKey({ key: pems.rsa[0], format: 'pem', type: 'x' })],
    ['a PEM that names a type of a public key, for a private key', (c) => c.createPrivateKey({ key: pems.rsa[0], format: 'pem', type: 'spki' })],
    ['a PEM that names a type it is not in', (c) => c.createPrivateKey({ key: pems.rsa[0], format: 'pem', type: 'sec1' })],
    ['a public PEM that names spki', (c) => c.createPublicKey({ key: pems.rsa[1], format: 'pem', type: 'spki' }).type],
    ['a DER that names no type', (c) => c.createPrivateKey({ key: der, format: 'der' })],
    ['a passphrase that is a number', (c) => c.createPrivateKey({ key: pems.rsa[0], passphrase: 5 })],
    ['a passphrase that is a boolean', (c) => c.createPublicKey({ key: pems.rsa[1], passphrase: true })],
    ['a format that is not one', (c) => c.createPrivateKey({ key: pems.rsa[0], format: 'x' })],
    ['a type before a passphrase', (c) => c.createPrivateKey({ key: pems.rsa[0], type: 'x', passphrase: 5 })]
  ])
})

describe('a CryptoKey', () => {
  it('is refused by name, as the key of sign and of verify, alone or in an object', async () => {
    const { privateKey, publicKey } = await nodeCrypto.webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
    for (const key of [privateKey, { key: privateKey }]) expect(() => shim.sign('sha256', d, key)).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.sign' }))
    for (const key of [publicKey, { key: publicKey }]) expect(() => shim.verify('sha256', d, key, Buffer.alloc(1))).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'crypto.verify' }))
  })
})

describe('padding and salt options for RSA', () => {
  const PSS = nodeCrypto.constants.RSA_PKCS1_PSS_PADDING
  const signed = (c: Api, options: object, key: Name = 'rsa', digest = 'sha256'): string => outcome(() => c.sign(digest, d, { key: priv(c, key), ...options })!.length)
  const verified = (c: Api, options: object, signature: Buffer, key: Name = 'rsa', digest = 'sha256'): string => outcome(() => c.verify(digest, d, { key: pub(c, key), ...options }, signature))

  it('answer every padding number as Node does', () => {
    const signature = real.sign('sha256', d, priv(real, 'rsa'))!
    for (const padding of [-2, -1, 0, 1, 2, 3, 4, 6, 7, 99]) {
      expect([padding, signed(shim, { padding }), verified(shim, { padding }, signature)]).toEqual([padding, signed(real, { padding }), verified(real, { padding }, signature)])
    }
  })

  it('answer every salt length and padding on an rsa-pss key as Node does', () => {
    for (const key of ['pssFree', 'pss256', 'pss1', 'pssMixed'] as const) {
      for (const padding of [undefined, 1, PSS]) {
        for (const saltLength of [undefined, -5, -4, -3, -2, -1, 0, 5, 10, 20, 31, 32, 33, 40, 94, 200]) {
          for (const digest of ['sha1', 'sha256', 'sha384']) {
            const made = nodeCrypto.sign(null, d, nodeCrypto.createPrivateKey(pems[key][0]))
            const label = [key, padding, saltLength, digest]
            // A signature of the key's own salt, to verify.
            expect([label, signed(shim, { padding, saltLength }, key, digest), verified(shim, { padding, saltLength }, made, key, digest)])
              .toEqual([label, signed(real, { padding, saltLength }, key, digest), verified(real, { padding, saltLength }, made, key, digest)])
          }
        }
      }
    }
  })

  it('answer the salt lengths a plain RSA key takes as Node does, across digests and key sizes', () => {
    for (const key of ['rsa', 'rsa512'] as const) {
      for (const digest of ['sha1', 'sha256', 'sha384', 'sha512']) {
        for (const saltLength of [undefined, -5, -4, -3, -2, -1, 0, 1, 20, 32, 48, 62, 64, 94, 200]) {
          const options = { padding: PSS, saltLength }
          expect([key, digest, saltLength, signed(shim, options, key, digest)]).toEqual([key, digest, saltLength, signed(real, options, key, digest)])
        }
      }
    }
  })

  /** The salt length a PSS signature by an RSA key holds: Node's own public-key operation recovers the encoded message. */
  function saltOf (signature: Buffer, key: nodeCrypto.KeyObject, hash: string, maskHash = hash): number {
    const bits = (key.asymmetricKeyDetails as { modulusLength: number }).modulusLength
    // An RSA-PSS key does no raw operation, so the same modulus and exponent are made a plain RSA key.
    const parts = childrenOf(parseAsn1(bitStringBytes(childrenOf(parseAsn1(new Uint8Array(key.export({ format: 'der', type: 'spki' }))))[1]!)))
    const plain = nodeCrypto.createPublicKey({ key: { kty: 'RSA', n: Buffer.from(bigIntToBytes(asBigInt(parts[0]!))).toString('base64url'), e: Buffer.from(bigIntToBytes(asBigInt(parts[1]!))).toString('base64url') }, format: 'jwk' })
    const encoded = nodeCrypto.publicDecrypt({ key: plain, padding: nodeCrypto.constants.RSA_NO_PADDING }, signature)
    const high = (bits - 1) & 7
    const em = high === 0 ? encoded.subarray(1) : encoded
    const hLen = nodeCrypto.createHash(hash).digest().length
    const masked = em.subarray(0, em.length - hLen - 1)
    const h = em.subarray(masked.length, masked.length + hLen)
    const mask = Buffer.concat(Array.from({ length: Math.ceil(masked.length / nodeCrypto.createHash(maskHash).digest().length) }, (_v, counter) => nodeCrypto.createHash(maskHash).update(h).update(Buffer.from([0, 0, 0, counter])).digest()))
    const data = Buffer.from(masked.map((byte, at) => byte ^ mask[at]!))
    if (high !== 0) data[0] = data[0]! & (0xff >> (8 - high))
    return masked.length - data.indexOf(1) - 1
  }

  it('use the salt length Node uses where the options leave it to the key', () => {
    for (const [key, digest, maskHash] of [['rsa', 'sha1', 'sha1'], ['rsa', 'sha256', 'sha256'], ['rsa', 'sha384', 'sha384'], ['rsa', 'sha512', 'sha512'], ['rsa512', 'sha256', 'sha256'], ['rsa512', 'sha384', 'sha384'], ['pssFree', 'sha256', 'sha256'], ['pss256', 'sha256', 'sha256'], ['pss1', 'sha1', 'sha1'], ['pssMixed', 'sha256', 'sha1']] as const) {
      for (const saltLength of [undefined, -1, -2, -3, -4, 0, 20, 33]) {
        const options = { padding: PSS, saltLength }
        const [mine, theirs] = [shim, real].map((c) => { try { return c.sign(digest, d, { key: priv(c, key), ...options })! } catch { return undefined } })
        expect([key, digest, saltLength, mine === undefined]).toEqual([key, digest, saltLength, theirs === undefined])
        if (mine !== undefined && theirs !== undefined) expect([key, digest, saltLength, saltOf(mine, nodeCrypto.createPublicKey(pems[key][1]), digest, maskHash)]).toEqual([key, digest, saltLength, saltOf(theirs, nodeCrypto.createPublicKey(pems[key][1]), digest, maskHash)])
      }
    }
  })

  it('verify a signature of each salt length as Node does, whatever salt length is asked', () => {
    for (const [key, digest] of [['rsa', 'sha256'], ['rsa', 'sha1'], ['pssFree', 'sha256'], ['pss256', 'sha256'], ['pssMixed', 'sha256']] as const) {
      for (const made of [0, 10, 20, 32, 40, -2]) {
        let signature: Buffer
        try { signature = nodeCrypto.sign(digest, d, { key: nodeCrypto.createPrivateKey(pems[key][0]), padding: PSS, saltLength: made }) } catch { continue }
        for (const asked of [undefined, -5, -4, -3, -2, -1, 0, 10, 20, 32, 40, 94]) {
          const options = { padding: PSS, saltLength: asked }
          expect([key, made, asked, verified(shim, options, signature, key, digest)]).toEqual([key, made, asked, verified(real, options, signature, key, digest)])
        }
      }
    }
  })
})

// ---------------------------------------------------------------------------------------------------- diffieHellman

describe('diffieHellman', () => {
  const second = Object.fromEntries(['P-256', 'P-384', 'P-521', 'secp256k1'].map((namedCurve) => [namedCurve, nodeCrypto.generateKeyPairSync('ec', { namedCurve })]))
  const x2 = nodeCrypto.generateKeyPairSync('x25519')
  const pair = (c: Api, key: nodeCrypto.KeyObject): nodeCrypto.KeyObject => c === shim ? shim.createPrivateKey(key.export({ format: 'pem', type: 'pkcs8' })) : key
  const publicOf = (c: Api, key: nodeCrypto.KeyObject): nodeCrypto.KeyObject => c === shim ? shim.createPublicKey(key.export({ format: 'pem', type: 'spki' })) : key

  it.each(['P-256', 'P-384', 'P-521', 'secp256k1'])('gives the shared secret of two %s keys, the same from either side', (curve) => {
    const [a, b] = [ec[curve]!, second[curve]!]
    const expected = hex(nodeCrypto.diffieHellman({ privateKey: a.privateKey, publicKey: b.publicKey }))
    expect(hex(shim.diffieHellman({ privateKey: pair(shim, a.privateKey), publicKey: publicOf(shim, b.publicKey) })!)).toBe(expected)
    expect(hex(shim.diffieHellman({ privateKey: pair(shim, b.privateKey), publicKey: publicOf(shim, a.publicKey) })!)).toBe(expected)
    expect(hex(shim.diffieHellman({ privateKey: pair(shim, a.privateKey), publicKey: pair(shim, b.privateKey) })!)).toBe(expected)
    expect(hex(shim.diffieHellman({ privateKey: pair(shim, a.privateKey), publicKey: publicOf(shim, a.publicKey) })!)).toBe(hex(nodeCrypto.diffieHellman({ privateKey: a.privateKey, publicKey: a.publicKey })))
  })

  it('gives the shared secret of two X25519 keys', () => {
    const expected = hex(nodeCrypto.diffieHellman({ privateKey: x.privateKey, publicKey: x2.publicKey }))
    expect(hex(shim.diffieHellman({ privateKey: pair(shim, x.privateKey), publicKey: publicOf(shim, x2.publicKey) })!)).toBe(expected)
    expect(hex(shim.diffieHellman({ privateKey: pair(shim, x2.privateKey), publicKey: publicOf(shim, x.publicKey) })!)).toBe(expected)
  })

  it('takes the RFC 7748 vectors', () => {
    const a = shim.createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', d: Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex').toString('base64url'), x: Buffer.from('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a', 'hex').toString('base64url') }, format: 'jwk' })
    const b = shim.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f', 'hex').toString('base64url') }, format: 'jwk' })
    expect(hex(shim.diffieHellman({ privateKey: a, publicKey: b })!)).toBe('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742')
  })

  sameAsNode([
    ['wants an object', (c) => c.diffieHellman()],
    ['wants an object that is no string', (c) => c.diffieHellman('x')],
    ['wants an object that is no array', (c) => c.diffieHellman([])],
    ['wants an object that is not null', (c) => c.diffieHellman(null)],
    ['wants a private key in it', (c) => c.diffieHellman({})],
    ['wants a private key that is a KeyObject', (c) => c.diffieHellman({ privateKey: 'x', publicKey: pub(c, 'p256') })],
    ['wants a private key that is not null', (c) => c.diffieHellman({ privateKey: null, publicKey: pub(c, 'p256') })],
    ['wants a public key in it', (c) => c.diffieHellman({ privateKey: priv(c, 'p256') })],
    ['wants a public key that is a KeyObject', (c) => c.diffieHellman({ privateKey: priv(c, 'p256'), publicKey: 'x' })],
    ['wants a function for the callback', (c) => c.diffieHellman({ privateKey: priv(c, 'p256'), publicKey: pub(c, 'p256') }, 5)],
    ['wants a null callback to be a function', (c) => c.diffieHellman({ privateKey: priv(c, 'p256'), publicKey: pub(c, 'p256') }, null)],
    ['wants a private key to be one', (c) => c.diffieHellman({ privateKey: pub(c, 'p256'), publicKey: pub(c, 'p256') })],
    ['wants no secret key as the private key', (c) => c.diffieHellman({ privateKey: c.createSecretKey(Buffer.from('a')), publicKey: pub(c, 'p256') })],
    ['wants no secret key as the public key', (c) => c.diffieHellman({ privateKey: priv(c, 'p256'), publicKey: c.createSecretKey(Buffer.from('a')) })],
    ['wants two keys of one type', (c) => c.diffieHellman({ privateKey: priv(c, 'x'), publicKey: pub(c, 'p256') })],
    ['wants keys that agree: Ed25519', (c) => c.diffieHellman({ privateKey: priv(c, 'ed'), publicKey: pub(c, 'ed') })],
    ['wants keys that agree: RSA', (c) => c.diffieHellman({ privateKey: priv(c, 'rsa'), publicKey: pub(c, 'rsa') })],
    ['wants keys that agree: RSA and EC', (c) => c.diffieHellman({ privateKey: priv(c, 'rsa'), publicKey: pub(c, 'p256') })],
    ['wants two keys of one curve: P-384 and P-256', (c) => c.diffieHellman({ privateKey: priv(c, 'p384'), publicKey: pub(c, 'p256') })],
    ['wants two keys of one curve: secp256k1 and P-256', (c) => c.diffieHellman({ privateKey: priv(c, 'k1'), publicKey: pub(c, 'p256') })],
    ['refuses an X25519 point of small order', (c) => c.diffieHellman({ privateKey: priv(c, 'x'), publicKey: c.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), Buffer.alloc(32)]), format: 'der', type: 'spki' }) })],
    ['masks the top bit of an X25519 point', (c) => hex(c.diffieHellman({ privateKey: priv(c, 'x'), publicKey: c.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), Buffer.alloc(32, 0xff)]), format: 'der', type: 'spki' }) })!)]
  ])
})
