// `KeyObject`, `createSecretKey`, `createPublicKey` and `createPrivateKey` of the page, held to Node's own crypto: each
// key Node makes is read here from every form it can be written in and written back, and what comes out is Node's
// bytes; each call that fails, fails with Node's class, code and message. Where Node does something the page cannot
// (an OpenSSL key type, a CryptoKey), the call is refused by name.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'
import { CURVES, decodePoint, ed25519PublicKey, publicPoint, x25519, x25519PublicKey } from '../crypto-curves.js'

/** Node's `crypto` as the cases call it: the key functions take what Node's types leave out, since a case may pass anything. */
interface KeyFunctions {
  createSecretKey: (key?: unknown, encoding?: unknown) => nodeCrypto.KeyObject
  createPublicKey: (key?: unknown) => nodeCrypto.KeyObject
  createPrivateKey: (key?: unknown) => nodeCrypto.KeyObject
  KeyObject: { new (...args: unknown[]): nodeCrypto.KeyObject, from: (key?: unknown) => nodeCrypto.KeyObject, prototype: nodeCrypto.KeyObject }
}
type Crypto = Omit<typeof nodeCrypto, keyof KeyFunctions> & KeyFunctions
const shim = page as unknown as Crypto
const real = nodeCrypto as unknown as Crypto
const hex = (value: Uint8Array | string): string => typeof value === 'string' ? value : Buffer.from(value).toString('hex')

/** What a call gives, or the class, code and message of what it throws, in one comparable text. */
function outcome (call: () => unknown): string {
  try {
    const value = call()
    return `returns ${typeof value === 'string' ? value : value instanceof Uint8Array ? hex(value) : JSON.stringify(value, (_k, x: unknown) => typeof x === 'bigint' ? `${x}n` : x instanceof Uint8Array ? hex(x) : x)}`
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    return `throws ${(error as Error).constructor.name} ${String(code)} ${message}`
  }
}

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

const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
const ec = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const ed = nodeCrypto.generateKeyPairSync('ed25519')
/** An RSA-PSS pair, which Node's types do not offer these options for. */
const pss = (options: object): nodeCrypto.KeyPairKeyObjectResult => nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength: 1024, ...options } as never) as unknown as nodeCrypto.KeyPairKeyObjectResult
/** `key.export(options)` with options Node's types do not allow in this combination: the call is the case. */
const write = (key: nodeCrypto.KeyObject, options: object): unknown => (key as unknown as { export: (o: object) => unknown }).export(options)
const pem = (key: nodeCrypto.KeyObject): string => key.export({ format: 'pem', type: key.type === 'private' ? 'pkcs8' : 'spki' }) as string
const pems = { rsaPriv: pem(rsa.privateKey), rsaPub: pem(rsa.publicKey), ecPriv: pem(ec.privateKey), ecPub: pem(ec.publicKey), edPriv: pem(ed.privateKey) }

/** Each case runs against Node and against the page; both must give the same outcome. */
function sameAsNode (cases: ReadonlyArray<readonly [string, (c: Crypto) => unknown]>): void {
  it.each(cases.map(([label, call]) => [label, call] as const))('%s', (_label, call) => {
    expect(outcome(() => call(shim))).toBe(outcome(() => call(real)))
  })
}

describe('createSecretKey', () => {
  sameAsNode([
    ['reads and writes the bytes', (c) => c.createSecretKey(Buffer.from('abcdefgh')).export()],
    ['takes a string in an encoding', (c) => c.createSecretKey('616263', 'hex').export()],
    ['takes a string in utf8 by default', (c) => c.createSecretKey('café').export()],
    ['takes an ArrayBuffer', (c) => c.createSecretKey(new Uint8Array([1, 2, 3]).buffer).export()],
    ['takes the bytes of a typed array, not its elements', (c) => c.createSecretKey(new Uint16Array([1, 2, 3])).export()],
    ['takes a DataView', (c) => c.createSecretKey(new DataView(new Uint8Array([1, 2, 3]).buffer)).export()],
    ['takes an empty key', (c) => c.createSecretKey(Buffer.alloc(0)).symmetricKeySize],
    ['reports its type, size and no asymmetric properties', (c) => { const k = c.createSecretKey(Buffer.from('abcdefgh')); return [k.type, k.symmetricKeySize, k.asymmetricKeyType, k.asymmetricKeyDetails, k.constructor.name] }],
    ['writes a JWK', (c) => c.createSecretKey(Buffer.from('abcdefgh')).export({ format: 'jwk' })],
    ['writes a JWK that needs base64url characters', (c) => c.createSecretKey(Buffer.alloc(40, 255)).export({ format: 'jwk' })],
    ['writes a buffer when asked for one, and with no options', (c) => { const k = c.createSecretKey(Buffer.from('ab')); const exp = (options?: object): unknown => (k as unknown as { export: (o?: object) => unknown }).export(options); return [exp({ format: 'buffer' }), exp({}), exp()] }],
    ['takes no PEM', (c) => c.createSecretKey(Buffer.from('a')).export({ format: 'pem' } as never)],
    ['wants an object for its options', (c) => c.createSecretKey(Buffer.from('a')).export(1 as never)],
    ['refuses a number', (c) => c.createSecretKey(1 as never)],
    ['refuses nothing at all', (c) => (c.createSecretKey as () => unknown)()],
    ['refuses another key object', (c) => c.createSecretKey(c.createSecretKey(Buffer.from('a')) as never)],
    ['refuses an unknown encoding', (c) => c.createSecretKey('abc', 'foo' as never)],
    ['keeps its own copy of the bytes', (c) => { const bytes = Buffer.from('abc'); const key = c.createSecretKey(bytes); bytes[0] = 0; const out = key.export(); out[0] = 0; return key.export() }],
    ['equals a key of the same bytes and no other', (c) => { const k = c.createSecretKey(Buffer.from('abc')); return [k.equals(c.createSecretKey(Buffer.from('abc'))), k.equals(c.createSecretKey(Buffer.from('abd'))), k.equals(c.createSecretKey(Buffer.from('ab')))] }],
    ['refuses to compare with a non-key', (c) => c.createSecretKey(Buffer.from('a')).equals(1 as never)],
    ['is a KeyObject', (c) => { const k = c.createSecretKey(Buffer.from('a')); return [k instanceof c.KeyObject, Object.prototype.toString.call(k)] }]
  ])
})

describe('KeyObject', () => {
  sameAsNode([
    ['cannot be made from a type and anything but a handle', (c) => new c.KeyObject('secret', {} as never)],
    ['cannot be made with no type', (c) => new (c.KeyObject as unknown as new () => unknown)()],
    ['cannot be called without new', (c) => (c.KeyObject as unknown as (type: string) => unknown)('secret')],
    ['has the members Node has', (c) => [Object.getOwnPropertyNames(c.KeyObject.prototype), Object.getOwnPropertyNames(Object.getPrototypeOf(c.createSecretKey(Buffer.from('a')))), Object.getOwnPropertyNames(Object.getPrototypeOf(Object.getPrototypeOf(c.createPublicKey(pems.rsaPub)))), Object.getOwnPropertyNames(Object.getPrototypeOf(c.createPublicKey(pems.rsaPub))), Object.getOwnPropertyNames(c.KeyObject)]],
    ['takes only a CryptoKey in from', (c) => c.KeyObject.from(1 as never)]
  ])
})

/** One generator of key pairs per kind and parameter set, and how many are made: the shorter the number a key holds, the rarer, so the EC kinds and the Edwards kind run more. */
const KINDS: ReadonlyArray<readonly [string, number, () => nodeCrypto.KeyPairKeyObjectResult]> = [
  ['rsa', 3, () => nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 })],
  ['rsa with exponent 3', 2, () => nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024, publicExponent: 3 })],
  ['rsa-pss without parameters', 2, () => pss({})],
  ['rsa-pss with a hash and a salt', 2, () => pss({ hashAlgorithm: 'sha256', saltLength: 32 })],
  ['rsa-pss with a different MGF1 hash', 2, () => pss({ hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha1', saltLength: 20 })],
  ['rsa-pss with every default named', 1, () => pss({ hashAlgorithm: 'sha1', mgf1HashAlgorithm: 'sha1', saltLength: 20 })],
  ['ec P-256', 20, () => nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })],
  ['ec P-384', 12, () => nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-384' })],
  ['ec P-521', 12, () => nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-521' })],
  ['ec secp256k1', 20, () => nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'secp256k1' })],
  ['ed25519', 20, () => nodeCrypto.generateKeyPairSync('ed25519')],
  ['x25519', 20, () => nodeCrypto.generateKeyPairSync('x25519')]
]

describe.each(KINDS)('a %s key', (_name, rounds, generate) => {
  const pairs = Array.from({ length: rounds }, generate)

  it('has the type, the details and the equality Node reports', () => {
    for (const [at, { publicKey, privateKey }] of pairs.entries()) {
      const priv = shim.createPrivateKey(pem(privateKey))
      const pub = shim.createPublicKey(pem(publicKey))
      expect(outcome(() => [priv.type, priv.asymmetricKeyType, priv.asymmetricKeyDetails, pub.type, pub.asymmetricKeyDetails]))
        .toBe(outcome(() => [privateKey.type, privateKey.asymmetricKeyType, privateKey.asymmetricKeyDetails, publicKey.type, publicKey.asymmetricKeyDetails]))
      expect(priv.equals(shim.createPrivateKey(pem(privateKey)))).toBe(true)
      expect(pub.equals(shim.createPublicKey(priv))).toBe(true)
      expect(priv.equals(pub)).toBe(false)
      // Another pair's key is another key; with one pair there is no other.
      expect(pub.equals(shim.createPublicKey(pem(pairs[(at + 1) % pairs.length]!.publicKey)))).toBe(pairs.length === 1)
    }
  })

  it('is written in every form as Node writes it, and read back from every form', () => {
    for (const { publicKey, privateKey } of pairs) {
      const priv = shim.createPrivateKey(pem(privateKey))
      const pub = shim.createPublicKey(pem(publicKey))
      for (const type of ['pkcs1', 'pkcs8', 'sec1'] as const) {
        for (const format of ['pem', 'der'] as const) {
          expect(outcome(() => write(priv, { format, type }))).toBe(outcome(() => write(privateKey, { format, type })))
        }
        const der = outcome(() => privateKey.export({ format: 'der', type })).startsWith('returns') ? privateKey.export({ format: 'der', type }) : undefined
        if (der === undefined) continue
        expect(outcome(() => shim.createPrivateKey({ key: der, format: 'der', type }).export({ format: 'der', type: 'pkcs8' }))).toBe(outcome(() => privateKey.export({ format: 'der', type: 'pkcs8' })))
        const text = privateKey.export({ format: 'pem', type }) as string
        expect(outcome(() => shim.createPublicKey(text).export({ format: 'pem', type: 'spki' }))).toBe(outcome(() => publicKey.export({ format: 'pem', type: 'spki' })))
      }
      for (const type of ['pkcs1', 'spki'] as const) {
        for (const format of ['pem', 'der'] as const) {
          expect(outcome(() => write(pub, { format, type }))).toBe(outcome(() => write(publicKey, { format, type })))
          expect(outcome(() => write(shim.createPublicKey(priv), { format, type }))).toBe(outcome(() => write(publicKey, { format, type })))
        }
      }
      expect(outcome(() => priv.export({ format: 'jwk' }))).toBe(outcome(() => privateKey.export({ format: 'jwk' })))
      expect(outcome(() => pub.export({ format: 'jwk' }))).toBe(outcome(() => publicKey.export({ format: 'jwk' })))
      if (!outcome(() => privateKey.export({ format: 'jwk' })).startsWith('returns')) continue
      const jwk = privateKey.export({ format: 'jwk' })
      expect(hex(shim.createPrivateKey({ key: jwk, format: 'jwk' }).export({ format: 'der', type: 'pkcs8' }) as Buffer)).toBe(hex(privateKey.export({ format: 'der', type: 'pkcs8' })))
      expect(hex(shim.createPublicKey({ key: jwk, format: 'jwk' }).export({ format: 'der', type: 'spki' }) as Buffer)).toBe(hex(publicKey.export({ format: 'der', type: 'spki' })))
      const publicJwk = publicKey.export({ format: 'jwk' })
      expect(hex(shim.createPublicKey({ key: publicJwk, format: 'jwk' }).export({ format: 'der', type: 'spki' }) as Buffer)).toBe(hex(publicKey.export({ format: 'der', type: 'spki' })))
    }
  })
})

describe('what each key argument is allowed to be', () => {
  const jwkRsa = rsa.privateKey.export({ format: 'jwk' }) as Record<string, string>
  const jwkEc = ec.privateKey.export({ format: 'jwk' }) as Record<string, string>
  const jwkEd = ed.privateKey.export({ format: 'jwk' }) as Record<string, string>
  const rsaPub = (c: Crypto): nodeCrypto.KeyObject => c.createPublicKey(pems.rsaPub)
  const rsaPriv = (c: Crypto): nodeCrypto.KeyObject => c.createPrivateKey(pems.rsaPriv)
  const spkiOfEc = ec.publicKey.export({ format: 'der', type: 'spki' })
  const point = spkiOfEc.subarray(spkiOfEc.length - 65)
  const compressed = Buffer.concat([Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex'), Buffer.from([2 + (point[64]! & 1)]), point.subarray(1, 33)])
  const hybrid = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), Buffer.from([6 + (point[64]! & 1)]), point.subarray(1)])
  const offCurve = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), Buffer.from([4]), point.subarray(1, 33), point.subarray(1, 33)])
  const privDer = rsa.privateKey.export({ format: 'der', type: 'pkcs8' })
  const pubDer = rsa.publicKey.export({ format: 'der', type: 'spki' })

  sameAsNode([
    ['a PEM string, a Buffer, an ArrayBuffer and a DataView read alike', (c) => [Buffer.from(pems.rsaPriv), new Uint8Array(Buffer.from(pems.rsaPriv)).buffer, new DataView(new Uint8Array(Buffer.from(pems.rsaPriv)).buffer)].map((key) => c.createPrivateKey(key).type)],
    ['a PEM with other text before it and after it', (c) => c.createPrivateKey(`Bag Attributes\n  x: y\n${pems.rsaPriv}junk`).type],
    ['a PEM with CRLF line ends', (c) => c.createPrivateKey(pems.rsaPriv.replace(/\n/g, '\r\n')).type],
    ['a PEM whose BEGIN line is indented', (c) => c.createPrivateKey(`\n\n  ${pems.rsaPriv}`)],
    ['the first of two keys in one text', (c) => [c.createPrivateKey(pems.rsaPriv + pems.ecPriv).asymmetricKeyType, c.createPublicKey(pems.ecPub + pems.ecPriv).asymmetricKeyType]],
    ['an EC PARAMETERS block before the key', (c) => c.createPrivateKey(`-----BEGIN EC PARAMETERS-----\nBggqhkjOPQMBBw==\n-----END EC PARAMETERS-----\n${c.createPrivateKey(pems.ecPriv).export({ format: 'pem', type: 'sec1' }) as string}`).asymmetricKeyType],
    ['a PKCS#1 public key PEM', (c) => c.createPublicKey(rsaPub(c).export({ format: 'pem', type: 'pkcs1' })).export({ format: 'jwk' })],
    ['a PKCS#1 public key PEM, asked for as private', (c) => c.createPrivateKey(rsaPub(c).export({ format: 'pem', type: 'pkcs1' }))],
    ['a SEC1 private key PEM, asked for as public', (c) => c.createPublicKey(c.createPrivateKey(pems.ecPriv).export({ format: 'pem', type: 'sec1' })).export({ format: 'jwk' })],
    ['a public key PEM, asked for as private', (c) => c.createPrivateKey(pems.rsaPub)],
    ['an EC public key PEM, asked for as private', (c) => c.createPrivateKey(pems.ecPub)],
    ['text that is no key', (c) => [c.createPrivateKey('garbage'), c.createPublicKey('garbage')]],
    ['no text at all', (c) => c.createPublicKey('')],
    ['no argument, for either function', (c) => [(c.createPublicKey as () => unknown)(), (c.createPrivateKey as () => unknown)()]],
    ['a number, for either function', (c) => [c.createPublicKey(1 as never), c.createPrivateKey(1 as never)]],
    ['null', (c) => c.createPublicKey(null as never)],
    ['an object with no key, for either function', (c) => [c.createPublicKey({} as never), c.createPrivateKey({} as never)]],
    ['an object whose key is a number', (c) => c.createPublicKey({ key: 1 } as never)],
    ['a public KeyObject, for createPublicKey', (c) => c.createPublicKey(rsaPub(c) as never)],
    ['a private KeyObject, for createPublicKey', (c) => c.createPublicKey(rsaPriv(c) as never).export({ format: 'jwk' })],
    ['a secret KeyObject, for createPublicKey', (c) => c.createPublicKey(c.createSecretKey(Buffer.from('a')) as never)],
    ['a private KeyObject, for createPrivateKey', (c) => c.createPrivateKey(rsaPriv(c) as never)],
    ['an unknown format', (c) => c.createPrivateKey({ key: pems.rsaPriv, format: 'foo' as never })],
    ['DER with no type', (c) => [c.createPublicKey({ key: pubDer, format: 'der' } as never), c.createPrivateKey({ key: privDer, format: 'der' } as never)]],
    ['DER with a type Node has no use for', (c) => [c.createPrivateKey({ key: privDer, format: 'der', type: 'spki' as never }), c.createPrivateKey({ key: privDer, format: 'der', type: 'foo' as never })]],
    ['DER with no format', (c) => c.createPublicKey({ key: pubDer, type: 'spki' } as never)],
    ['DER bytes as the plain argument', (c) => c.createPublicKey(pubDer)],
    ['an SPKI given as PKCS#1', (c) => c.createPublicKey({ key: rsa.publicKey.export({ format: 'der', type: 'pkcs1' }), format: 'der', type: 'spki' })],
    ['a private key given as SPKI', (c) => c.createPublicKey({ key: privDer, format: 'der', type: 'spki' })],
    ['a PKCS#8 given as PKCS#1', (c) => c.createPrivateKey({ key: privDer, format: 'der', type: 'pkcs1' }).type],
    ['a private key given as the public type pkcs8', (c) => c.createPublicKey({ key: privDer, format: 'der', type: 'pkcs8' }).type],
    ['a PKCS#1 public key in DER', (c) => c.createPublicKey({ key: rsa.publicKey.export({ format: 'der', type: 'pkcs1' }), format: 'der', type: 'pkcs1' }).export({ format: 'jwk' })],
    ['a compressed EC point, kept compressed', (c) => { const k = c.createPublicKey({ key: compressed, format: 'der', type: 'spki' }); return [k.export({ format: 'der', type: 'spki' }), k.export({ format: 'jwk' })] }],
    ['a hybrid EC point, kept hybrid', (c) => c.createPublicKey({ key: hybrid, format: 'der', type: 'spki' }).export({ format: 'der', type: 'spki' })],
    ['an EC point that is on no curve', (c) => c.createPublicKey({ key: offCurve, format: 'der', type: 'spki' })],
    ['the key of an X.509 certificate', (c) => c.createPublicKey(CERTIFICATE).export({ format: 'jwk' })],
    ['a certificate, asked for as private', (c) => c.createPrivateKey(CERTIFICATE)],
    ['a JWK of each kind', (c) => [jwkRsa, jwkEc, jwkEd].map((jwk) => c.createPrivateKey({ key: jwk, format: 'jwk' }).export({ format: 'jwk' }))],
    ['a private JWK, asked for as public', (c) => [jwkRsa, jwkEc, jwkEd].map((jwk) => c.createPublicKey({ key: jwk, format: 'jwk' }).export({ format: 'jwk' }))],
    ['a public RSA JWK, asked for as private', (c) => c.createPrivateKey({ key: rsa.publicKey.export({ format: 'jwk' }), format: 'jwk' })],
    ['an RSA JWK with d and not the primes', (c) => c.createPrivateKey({ key: { kty: 'RSA', n: jwkRsa.n, e: jwkRsa.e, d: jwkRsa.d } as never, format: 'jwk' })],
    ['an RSA JWK with no n', (c) => c.createPrivateKey({ key: { ...jwkRsa, n: undefined } as never, format: 'jwk' })],
    ['an RSA JWK whose n is a number', (c) => c.createPrivateKey({ key: { ...jwkRsa, n: 1 } as never, format: 'jwk' })],
    ['a JWK given as text', (c) => c.createPrivateKey({ key: JSON.stringify(jwkRsa) as never, format: 'jwk' })],
    ['a JWK given as a number', (c) => c.createPublicKey({ key: 5 as never, format: 'jwk' })],
    ['a JWK with no kty, or one that is none of the kinds', (c) => [c.createPrivateKey({ key: { n: jwkRsa.n } as never, format: 'jwk' }), c.createPrivateKey({ key: { kty: 'oct', k: 'YQ' } as never, format: 'jwk' })]],
    ['an EC JWK with a curve Node reads and this does not read as a curve', (c) => [c.createPrivateKey({ key: { ...jwkEc, crv: 'P-999' }, format: 'jwk' }), c.createPrivateKey({ key: { ...jwkEc, crv: 'P-224' }, format: 'jwk' })]],
    ['an EC JWK with no d, for a private key', (c) => c.createPrivateKey({ key: { ...jwkEc, d: undefined } as never, format: 'jwk' })],
    ['an EC JWK with no x, with no x and y', (c) => [c.createPublicKey({ key: { ...jwkEc, x: undefined } as never, format: 'jwk' }), c.createPrivateKey({ key: { ...jwkEc, x: undefined, y: undefined } as never, format: 'jwk' })]],
    ['an EC JWK whose point is on no curve, or whose x is short', (c) => [c.createPublicKey({ key: { ...jwkEc, y: jwkEc.x }, format: 'jwk' }), c.createPublicKey({ key: { ...jwkEc, x: 'AQ' }, format: 'jwk' })]],
    ['an OKP JWK without d, without x, with a short x', (c) => [c.createPublicKey({ key: { ...jwkEd, d: undefined } as never, format: 'jwk' }).asymmetricKeyType, c.createPrivateKey({ key: { ...jwkEd, x: undefined } as never, format: 'jwk' }).export({ format: 'jwk' }), c.createPublicKey({ key: { ...jwkEd, x: 'AQ' }, format: 'jwk' })]],
    ['an OKP JWK of the other curve, or of Ed448', (c) => [c.createPublicKey({ key: { ...jwkEd, crv: 'X25519' }, format: 'jwk' }).asymmetricKeyType, c.createPublicKey({ key: { ...jwkEd, crv: 'Ed448' }, format: 'jwk' })]]
  ])
})

describe('exporting what the key allows', () => {
  const keys = (c: Crypto): Array<[string, nodeCrypto.KeyObject]> => [['rsa public', c.createPublicKey(pems.rsaPub)], ['rsa private', c.createPrivateKey(pems.rsaPriv)], ['ec private', c.createPrivateKey(pems.ecPriv)]]
  const calls: ReadonlyArray<readonly [string, object | undefined]> = [
    ['no options', undefined],
    ['no format', { type: 'spki' }],
    ['no type', { format: 'pem' }],
    ['a type that is no type', { format: 'pem', type: 'foo' }],
    ['a format that is no format', { format: 'foo', type: 'pkcs8' }],
    ['spki', { format: 'pem', type: 'spki' }],
    ['pkcs8', { format: 'pem', type: 'pkcs8' }],
    ['sec1', { format: 'pem', type: 'sec1' }],
    ['pkcs1', { format: 'pem', type: 'pkcs1' }],
    ['a JWK with a cipher', { format: 'jwk', cipher: 'aes-256-cbc', passphrase: 'x' }],
    ['a cipher and no passphrase', { format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc' }],
    ['a passphrase and no cipher', { format: 'pem', type: 'pkcs8', passphrase: 'x' }],
    ['a cipher that is a number', { format: 'pem', type: 'pkcs8', cipher: 1, passphrase: 'x' }],
    ['a passphrase that is a number', { format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 1 }],
    ['a cipher that does not exist', { format: 'pem', type: 'pkcs8', cipher: 'foo', passphrase: 'x' }],
    ['a DER PKCS#1 with a cipher', { format: 'der', type: 'pkcs1', cipher: 'aes-256-cbc', passphrase: 'x' }],
    ['a DER SEC1 with a cipher', { format: 'der', type: 'sec1', cipher: 'aes-256-cbc', passphrase: 'x' }],
    ['a public key with a cipher', { format: 'pem', type: 'spki', cipher: 'aes-256-cbc', passphrase: 'x' }]
  ]
  it.each(calls)('%s gives the key Node gives', (_label, options) => {
    const shimmed = keys(shim).map(([name, key]) => `${name}: ${outcome(() => key.export(options as never))}`)
    const expected = keys(real).map(([name, key]) => `${name}: ${outcome(() => key.export(options as never))}`)
    expect(shimmed).toEqual(expected)
  })
})

describe('a private key protected by a passphrase', () => {
  const ciphers = ['aes-128-cbc', 'aes-192-cbc', 'aes-256-cbc', 'des-ede3-cbc']
  const forms = [['pkcs8', 'pem'], ['pkcs8', 'der'], ['pkcs1', 'pem'], ['sec1', 'pem']] as const
  const jwkOf = (key: nodeCrypto.KeyObject): string => JSON.stringify(key.export({ format: 'jwk' }))

  it.each(ciphers.flatMap((cipher) => forms.map(([type, format]) => [cipher, type, format] as const)))('%s in %s %s is read by Node when written here, and the other way round', (cipher, type, format) => {
    const node = type === 'sec1' ? ec.privateKey : rsa.privateKey
    const mine = shim.createPrivateKey(pem(node))
    const options = { format, type, cipher, passphrase: 'pass' } as never
    const written = mine.export(options)
    const read = (c: Crypto, text: string | Buffer): nodeCrypto.KeyObject => c.createPrivateKey(typeof text === 'string' ? { key: text, passphrase: 'pass' } : { key: text, format: 'der', type, passphrase: 'pass' })
    expect(jwkOf(read(real, written as string | Buffer))).toBe(jwkOf(node))
    expect(jwkOf(read(shim, written as string | Buffer))).toBe(jwkOf(node))
    expect(jwkOf(read(shim, node.export(options) as string | Buffer))).toBe(jwkOf(node))
    if (typeof written === 'string') expect(written.split('\n')[0]).toBe((node.export(options) as string).split('\n')[0])
  })

  it('is written with fresh salt and IV each time, and in the layout OpenSSL writes', () => {
    const mine = shim.createPrivateKey(pems.rsaPriv)
    const options = { format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'pass' } as never
    expect(mine.export(options)).not.toBe(mine.export(options))
    const legacy = mine.export({ format: 'pem', type: 'pkcs1', cipher: 'aes-256-cbc', passphrase: 'pass' } as never) as string
    expect(legacy).toMatch(/^-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,[0-9A-F]{32}\n\n[A-Za-z0-9+/=\n]+-----END RSA PRIVATE KEY-----\n$/)
    const words = (key: string): string[] => key.split('\n').slice(0, 3).map((line) => line.replace(/[0-9A-F]{32}$/, 'IV'))
    expect(words(legacy)).toEqual(words(rsa.privateKey.export({ format: 'pem', type: 'pkcs1', cipher: 'aes-256-cbc', passphrase: 'pass' }) as string))
  })

  const protectedPem = rsa.privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'pw' }) as string
  const protectedDer = rsa.privateKey.export({ format: 'der', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'pw' })
  const legacyPem = rsa.privateKey.export({ format: 'pem', type: 'pkcs1', cipher: 'des-ede3-cbc', passphrase: 'pw' }) as string
  sameAsNode([
    ['reads it with the passphrase as a string, a buffer, or for the public key', (c) => [c.createPrivateKey({ key: protectedPem, passphrase: 'pw' }).type, c.createPrivateKey({ key: protectedPem, passphrase: Buffer.from('pw') }).type, c.createPublicKey({ key: protectedPem, passphrase: 'pw' }).type]],
    ['ignores a passphrase for a key that has none', (c) => c.createPrivateKey({ key: pems.rsaPriv, passphrase: 'zz' }).type],
    ['asks for the passphrase of a PEM', (c) => [c.createPrivateKey(protectedPem), c.createPublicKey(protectedPem), c.createPrivateKey(legacyPem)].length],
    ['asks for the passphrase of a DER', (c) => c.createPrivateKey({ key: protectedDer, format: 'der', type: 'pkcs8' })],
    ['refuses a wrong passphrase of a PEM, a DER and a traditional PEM', (c) => [c.createPrivateKey({ key: protectedPem, passphrase: 'no' }), c.createPrivateKey({ key: protectedDer, format: 'der', type: 'pkcs8', passphrase: 'no' }), c.createPrivateKey({ key: legacyPem, passphrase: 'no' })]],
    ['reads a DER with its passphrase', (c) => c.createPrivateKey({ key: protectedDer, format: 'der', type: 'pkcs8', passphrase: 'pw' }).export({ format: 'jwk' })],
    ['reads a traditional PEM under triple DES', (c) => c.createPrivateKey({ key: legacyPem, passphrase: 'pw' }).export({ format: 'jwk' })]
  ])
})

/** Keys written by the `openssl` command: the forms an app is most likely to hold. Generated once; the passphrase of the protected ones is `secret`. */
const OPENSSL: Record<string, string> = {
  'ec-params': `-----BEGIN EC PARAMETERS-----
BggqhkjOPQMBBw==
-----END EC PARAMETERS-----
-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIE7uVU/C0kk/R5h67a9b0j1yVvztrGK4F44289bQuCu8oAoGCCqGSM49
AwEHoUQDQgAERwCMWDFW4FuuzqH3M+BclKzHzhop5JAFgFHBHhwGgF4brqGYw6cj
35p2igyzhtTI609bN4WeVA6HBgB2aLxYDg==
-----END EC PRIVATE KEY-----
`,
  'k1-sec1': `-----BEGIN EC PRIVATE KEY-----
MHQCAQEEIO8NWt77GUktJTzY9ut8Y6akaylrA61+LfiiBY+ptytjoAcGBSuBBAAK
oUQDQgAEaKrLikbttezV7oNLY3X/A7Z3zBlWh52C5r6Btsfh41SFa0Lq95BV/KrU
SBjGZPGDa8cgU9ZT/DiA+Z1aYlC5rg==
-----END EC PRIVATE KEY-----
`,
  'ed': `-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEIBXtDYOQQ9ZLQkhqvz4SCIBv6yRGof7Irv7RMPoxm43f
-----END PRIVATE KEY-----
`,
  'x': `-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VuBCIEIMgcacX0AQPFnSMhFQviwzN/QlC3HI1++YrLT/0czFxc
-----END PRIVATE KEY-----
`,
  'rsa-trad': `-----BEGIN RSA PRIVATE KEY-----
MIICXAIBAAKBgQCtLQIMhxbLLpS3095W2tovLXVTepHJUQLcJNhwacuVcY+UfTeW
1Ff2l7N95Hf51M/bAmRtMVkiwEg4wedQX1RtscmufcddjQPU6THI10EBFBnfBhvZ
GUWo6cRObiROfR3tjSBUjFFciaeviooq2RplXK+P1CB8jkTji1khYpd7eQIDAQAB
AoGAKPUYIvZgQbXGnqORVmF0cOwDb7bxe/eZAZAFULD04Wd2WdwzpYybMUs3vHKo
nYHjlxy9u8WMG1f2vNW/a5bgVJ2yds60CPguHwZaMY82uasvQc8trTFiS1YfX37r
dtIL5XiGS3GGUNS6AL9Z9MhSTrMmgd2tkT+EuF3IR9FKEXECQQDYGzvocRt5fLfD
+TdkSIQ1uThva2dfWgPFzTuuew33cjQ9XLZ+gxSigoF04zV3emUlRjTmOHvSn9cp
YoYNcm2fAkEAzST1gQIY6h7PpNZl0sJuswYgPT8SR06ZCzZWGLu4qyaLuFkfNond
fSGFqewgODezfdD+XrAQX1Hw7LAn023P5wJAWZAH5xChW1sl6fFqVIR9TqqhygOQ
RwNOVvb0yh4zrp7FKb034PzAW42My32y1f6C1sze9Z7pKmSWTo+HkSEgbwJAF/ib
n2mJU8Ip7U8IMup5WP38QmveTOrIQ2EkClvVJlqotO/lD9BoSzjhj4uB8E/B74++
SX41S44douqqnLAWPQJBAMLN7R6OYs/CcA5rZ1Wacdg6sDuiKzpYfLRQiaf/eWRW
uW4rvk//7Sy8RLZtAZKaVycQbctVwJeP6H6QIniG2GA=
-----END RSA PRIVATE KEY-----
`,
  'pss': `-----BEGIN PRIVATE KEY-----
MIICqwIBADBBBgkqhkiG9w0BAQowNKAPMA0GCWCGSAFlAwQCAgUAoRwwGgYJKoZI
hvcNAQEIMA0GCWCGSAFlAwQCAQUAogMCATAEggJhMIICXQIBAAKBgQCtnf8bAcKf
ulY5s+SLVxISGoZquQfNXdYnZDsJmBacSDvBe+tvmQlUZcK3MqCqaOs/AaQ1JytB
iZPGevo3t41R1d9KuqRb2adDFIMT86dQcWvCFCmXq6lVuxC9nmzo9hS+4ZsDj6oF
rmXARVWCDVfmlUDSfQ+mf+qiSEeRfp8RDwIDAQABAoGAVymJF3/su9AK1fFQffv6
oIgcj5vRJPNFPoV9djWatF83UM3rxx0np+1msh6Ctsrxv7INRHojp0VwoSbAVBSc
p3MvhofJK1p6+FXJ/5ELLhOCE2lfHzQLjKDdaWmIVIF3qf6gWvV/DF6zCC7CQlpj
acF63eEjz+bHRVvevPRqxrECQQDdRcgmxJzpyxznaSZtN3akc8vhL+l55pLI4yuF
FrbIhM1E1PVeQQoMtq3vVSokzk0cyge6thDtf/R2cpcuJFWjAkEAyN2H76RG6jVr
F2/wxPToRHKT/uMko25CEEX7/JjMYIo8qZ/m9sZaJzx0j5cryW6halxPwxlqqid7
49Hz1PSVpQJBANM3zHJtVhe6QjIH5p10xzT+ME0Z7jXlypImf6GAaCSK2GLvIfXC
AfTW4LvIQP13TJbBp5UsPIZpkRMMGZH7Lx8CQDj2IauCwZ1/Yow18WhZL1jhyThZ
/7Tc+p0Uy53ZUvP5n7RWpS/MFhrUWRWzP/aSifHYlcH0/juckNSNYIE+jwUCQQDJ
apMUPlmBi0rBM/lgyYeh+kJjvUNbCqXqE59iF+MRev1y+WvayEKatDcrBoRZvuOi
nJOvsZ6mbyl0GwLMnrUr
-----END PRIVATE KEY-----
`,
  'p384-sha1': `-----BEGIN ENCRYPTED PRIVATE KEY-----
MIIBDjBJBgkqhkiG9w0BBQ0wPDAbBgkqhkiG9w0BBQwwDgQIZ+yosxUfAKkCAgPo
MB0GCWCGSAFlAwQBAgQQvvGn1ONMdVOZxCZwbdoSbwSBwMovt+hdvnVo+SfOJwia
PNRpBVHKo4oraS8ZiouAW0Hv0oo9Mzc2FXb2bD6Jrlm6yCu26HFeZ3DfN+rDI/l3
M5GcH6IpNgdNGI82E5WGECWP6PblLa6zg/X49kSrOFpZqtrWa0OKQMvfjthz4Kar
5hZ8Z0Sgi9e7qA2sUSh/nSu38IZ527kUoELy9EEcD3N2kSbeNcqE0dgJxhXVZlAf
MwG4FzXN7NCYLtP3AnKwuOjxH8+0UXTknycXpwDUJaNB3w==
-----END ENCRYPTED PRIVATE KEY-----
`,
  'p384-sha512': `-----BEGIN ENCRYPTED PRIVATE KEY-----
MIIBHDBXBgkqhkiG9w0BBQ0wSjApBgkqhkiG9w0BBQwwHAQIPXctMNyu7SECAgPo
MAwGCCqGSIb3DQILBQAwHQYJYIZIAWUDBAEqBBAAMoAMT2ovB1RJP1VcnmcNBIHA
HhOHMl3a1k5rbORoZKQfd0+gY0kxch7I2Ca8LcnKAs0d3sl74YBrKnR1XkQmtwM+
14NYsKdKT8aiKFQoWKRVge95odc3HQDiFzWZd2ovs0BC9Iuc73gSjr1rjhUOyhl0
tAp1pKtPBUsGnuwAUajKVBNeHnGVZBZ526QAgrlgWqV3Sz8El5OpDkV0cQyz5CUz
96dX6vDHV41XiKaBRS+RuIDttwSq7CUnRgu2ilc2tJpEl+noYSpmklw1SwEzOXFK
-----END ENCRYPTED PRIVATE KEY-----
`,
  'k1-enc': `-----BEGIN EC PRIVATE KEY-----
Proc-Type: 4,ENCRYPTED
DEK-Info: AES-256-CBC,2B07A30B6707D0EB32F6A17E6A6BAACB

iznMn5yPiZRzfBy1eC859bGc0z24JuWuP6vsN1tQ8iBDewOHuL8Mfetpzgsj9oNu
fsaQFYKoD+v4dcyn0FGZwHmo9CgPkH2R48jARHeoo4m25bnSIhR12qocNk3D2rjT
rVk3RMyR5aDxTRM6IUFi7EXOrch31qITWPdFFuJHGRM=
-----END EC PRIVATE KEY-----
`
}

describe('keys written by the openssl command', () => {
  sameAsNode([
    ...['ec-params', 'k1-sec1', 'ed', 'x', 'rsa-trad', 'pss'].map((name) => [`${name} is read as Node reads it`, (c: Crypto) => { const key = c.createPrivateKey(OPENSSL[name]!); return [key.asymmetricKeyType, key.asymmetricKeyDetails, key.export({ format: 'der', type: 'pkcs8' }), c.createPublicKey(OPENSSL[name]!).export({ format: 'der', type: 'spki' })] }] as const),
    ...['p384-sha1', 'p384-sha512', 'k1-enc'].map((name) => [`${name} is read with its passphrase, and not without`, (c: Crypto) => [c.createPrivateKey({ key: OPENSSL[name], passphrase: 'secret' }).export({ format: 'jwk' }), c.createPrivateKey(OPENSSL[name])]] as const)
  ])
})

describe('what the page refuses by name', () => {
  const refusal = (call: () => unknown): { name: string, api: string } => {
    try { call() } catch (error) { return { name: (error as Error).name, api: (error as { api?: string }).api ?? '' } }
    return { name: 'returned', api: '' }
  }
  const dsa = (): nodeCrypto.KeyPairKeyObjectResult => nodeCrypto.generateKeyPairSync('dsa', { modulusLength: 1024, divisorLength: 160 })

  it.each([
    ['ed448', () => nodeCrypto.generateKeyPairSync('ed448')],
    ['x448', () => nodeCrypto.generateKeyPairSync('x448')],
    ['dsa', dsa],
    ['an EC key on P-224', () => nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'secp224r1' })],
    ['an EC key on a Brainpool curve', () => nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'brainpoolP256r1' })]
  ])('%s, private and public, in PEM', (_name, make) => {
    const { privateKey, publicKey } = make()
    expect(refusal(() => shim.createPrivateKey(pem(privateKey)))).toEqual({ name: 'OrivonShimError', api: 'crypto.createPrivateKey' })
    expect(refusal(() => shim.createPublicKey(pem(publicKey)))).toEqual({ name: 'OrivonShimError', api: 'crypto.createPublicKey' })
  })

  it('a JWK of kind AKP', () => {
    expect(refusal(() => shim.createPublicKey({ key: { kty: 'AKP', alg: 'ML-DSA-44', pub: 'AAAA' } as never, format: 'jwk' }))).toEqual({ name: 'OrivonShimError', api: 'crypto.createPublicKey' })
  })

  it('a CryptoKey, in createPublicKey and in KeyObject.from, and toCryptoKey', async () => {
    const cryptoKey = await globalThis.crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign']) as CryptoKey
    expect(refusal(() => shim.createPublicKey(cryptoKey as never))).toEqual({ name: 'OrivonShimError', api: 'crypto.createPublicKey' })
    expect(refusal(() => shim.KeyObject.from(cryptoKey as never))).toEqual({ name: 'OrivonShimError', api: 'crypto.KeyObject.from' })
    expect(refusal(() => shim.createSecretKey(Buffer.from('a')).toCryptoKey('HMAC' as never, true, ['sign']))).toEqual({ name: 'OrivonShimError', api: 'crypto.KeyObject#toCryptoKey' })
    expect(refusal(() => shim.createPublicKey(pems.rsaPub).toCryptoKey({ name: 'RSA-OAEP', hash: 'SHA-256' } as never, true, ['encrypt']))).toEqual({ name: 'OrivonShimError', api: 'crypto.KeyObject#toCryptoKey' })
  })

  it('a protected private key written under a cipher the page has no code for', () => {
    expect(refusal(() => shim.createPrivateKey(pems.rsaPriv).export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-ecb', passphrase: 'x' }))).toEqual({ name: 'OrivonShimError', api: 'crypto.KeyObject#export' })
  })
})

describe('a KeyObject where a function takes a key', () => {
  const data = Buffer.from('hello world')
  const iv = Buffer.alloc(16, 7)
  const secretBytes = Buffer.from('0123456789abcdef0123456789abcdef')
  const sig = nodeCrypto.createSign('sha256').update(data).sign(rsa.privateKey)

  sameAsNode([
    ['signs with a private key, as a key and as { key }', (c) => [c.createSign('sha256').update(data).sign(c.createPrivateKey(pems.rsaPriv)), c.createSign('sha256').update(data).sign({ key: c.createPrivateKey(pems.rsaPriv) })]],
    ['signs in hex', (c) => c.createSign('sha256').update(data).sign(c.createPrivateKey(pems.rsaPriv), 'hex')],
    ['does not sign with a public key', (c) => c.createSign('sha256').update(data).sign(c.createPublicKey(pems.rsaPub))],
    ['does not sign with a secret key', (c) => c.createSign('sha256').update(data).sign(c.createSecretKey(secretBytes))],
    ['verifies with a public key, a private key, and { key }', (c) => ['rsaPub', 'rsaPriv'].map((name) => c.createVerify('sha256').update(data).verify(name === 'rsaPub' ? c.createPublicKey(pems.rsaPub) : c.createPrivateKey(pems.rsaPriv), sig)).concat(c.createVerify('sha256').update(data).verify({ key: c.createPublicKey(pems.rsaPub) }, sig))],
    ['rejects a signature of other data', (c) => c.createVerify('sha256').update('x').verify(c.createPublicKey(pems.rsaPub), sig)],
    ['does not verify with a secret key', (c) => c.createVerify('sha256').update(data).verify(c.createSecretKey(secretBytes), sig)],
    ['an ECDSA signature made by Node verifies', (c) => c.createVerify('sha256').update(data).verify(c.createPublicKey(pems.ecPub), nodeCrypto.createSign('sha256').update(data).sign(ec.privateKey))],
    ['encrypts for a public key and decrypts with a private one', (c) => c.privateDecrypt(c.createPrivateKey(pems.rsaPriv), nodeCrypto.publicEncrypt(rsa.publicKey, data))],
    ['encrypts with the public half of a private key', (c) => nodeCrypto.privateDecrypt(rsa.privateKey, c.publicEncrypt(c.createPrivateKey(pems.rsaPriv), data))],
    ['encrypts with OAEP and a hash in an options object', (c) => nodeCrypto.privateDecrypt({ key: rsa.privateKey, oaepHash: 'sha256' }, c.publicEncrypt({ key: c.createPublicKey(pems.rsaPub), oaepHash: 'sha256' }, data))],
    ['does not decrypt with a public key', (c) => c.privateDecrypt(c.createPublicKey(pems.rsaPub), Buffer.alloc(128))],
    ['does not encrypt for a secret key', (c) => c.publicEncrypt(c.createSecretKey(secretBytes), data)],
    ['encrypts with a private key and decrypts with the public half', (c) => nodeCrypto.publicDecrypt(rsa.publicKey, c.privateEncrypt(c.createPrivateKey(pems.rsaPriv), data))],
    ['decrypts with a public key what a private key encrypted', (c) => c.publicDecrypt(c.createPublicKey(pems.rsaPub), nodeCrypto.privateEncrypt(rsa.privateKey, data))],
    ['does not encrypt with a public key as a private one', (c) => c.privateEncrypt(c.createPublicKey(pems.rsaPub), data)],
    ['enciphers with a secret key', (c) => { const x = c.createCipheriv('aes-256-cbc', c.createSecretKey(secretBytes), iv); return Buffer.concat([x.update(data), x.final()]) }],
    ['deciphers with a secret key', (c) => { const x = nodeCrypto.createCipheriv('aes-256-cbc', secretBytes, iv); const d = c.createDecipheriv('aes-256-cbc', c.createSecretKey(secretBytes), iv); return Buffer.concat([d.update(Buffer.concat([x.update(data), x.final()])), d.final()]).toString() }],
    ['enciphers in GCM with a secret key', (c) => { const x = c.createCipheriv('aes-256-gcm', c.createSecretKey(secretBytes), iv.subarray(0, 12)); return [Buffer.concat([x.update(data), x.final()]), x.getAuthTag()] }],
    ['does not encipher with a public key', (c) => c.createCipheriv('aes-256-cbc', c.createPublicKey(pems.rsaPub), iv)],
    ['keeps the cipher\'s own check of the key size', (c) => c.createCipheriv('aes-128-cbc', c.createSecretKey(secretBytes), iv)],
    ['computes an HMAC with a secret key', (c) => c.createHmac('sha256', c.createSecretKey(secretBytes)).update(data).digest('hex')],
    ['computes an HMAC with a string as before', (c) => c.createHmac('sha256', 'key').update(data).digest('hex')],
    ['does not compute an HMAC with a public key', (c) => c.createHmac('sha256', c.createPublicKey(pems.rsaPub))]
  ])
})

describe('an EC KeyObject signs and verifies on every curve, against Node\'s own signatures', () => {
  it.each(['P-256', 'P-384', 'P-521', 'secp256k1'])('%s', (namedCurve) => {
    const { privateKey, publicKey } = nodeCrypto.generateKeyPairSync('ec', { namedCurve })
    const data = Buffer.from('hello')
    const signature = shim.createSign('sha256').update(data).sign(shim.createPrivateKey(pem(privateKey)))
    expect(nodeCrypto.createVerify('sha256').update(data).verify(publicKey, signature)).toBe(true)
    expect(shim.createVerify('sha256').update(data).verify(shim.createPublicKey(pem(publicKey)), nodeCrypto.createSign('sha256').update(data).sign(privateKey))).toBe(true)
    expect(shim.createVerify('sha256').update('other').verify(shim.createPublicKey(pem(publicKey)), signature)).toBe(false)
  })
})

describe('the curve arithmetic under a key', () => {
  it.each(CURVES.map((curve) => [curve.name, curve] as const))('%s: the private scalar 1 gives the base point and n - 1 gives its negative', (_name, curve) => {
    const one = decodePoint(curve, publicPoint(curve, Uint8Array.of(1)))!
    expect([one.x, one.y]).toEqual([curve.gx, curve.gy])
    const negative = decodePoint(curve, publicPoint(curve, Buffer.from((curve.n - 1n).toString(16).padStart(curve.size * 2, '0'), 'hex')))!
    expect([negative.x, negative.y]).toEqual([curve.gx, curve.p - curve.gy])
    expect(() => publicPoint(curve, Buffer.from(curve.n.toString(16).padStart(curve.size * 2, '0'), 'hex'))).toThrow(RangeError)
  })

  it('Ed25519 gives the public key of RFC 8032 section 7.1 test 1', () => {
    expect(hex(ed25519PublicKey(Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex')))).toBe('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')
  })

  it('X25519 gives the public key and the shared secret of RFC 7748 section 6.1', () => {
    const alice = Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex')
    const bob = Buffer.from('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb', 'hex')
    expect(hex(x25519PublicKey(alice))).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a')
    expect(hex(x25519(alice, x25519PublicKey(bob)))).toBe('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742')
  })

  it('a point that is on the curve decodes in all three forms, and a point that is not does not', () => {
    const curve = CURVES[0]!
    const point = publicPoint(curve, Uint8Array.of(7))
    const { x, y } = decodePoint(curve, point)!
    const compressed = Uint8Array.of(2 + Number(y & 1n), ...Buffer.from(x.toString(16).padStart(64, '0'), 'hex'))
    expect(decodePoint(curve, compressed)).toMatchObject({ x, y, form: 'compressed' })
    expect(decodePoint(curve, Uint8Array.of(4, ...Buffer.alloc(64, 1)))).toBeUndefined()
    expect(decodePoint(curve, Uint8Array.of(9, ...point.subarray(1)))).toBeUndefined()
  })
})
