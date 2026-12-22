// What an asymmetric key is made of, and its encodings: PKCS#1, PKCS#8, SEC1 and SPKI in DER, and the JWK form, for
// `rsa`, `rsa-pss`, `ec` (P-256, P-384, P-521, secp256k1), `ed25519` and `x25519`. A key read from any of them becomes
// one `AsymmetricKey`, and one written from it has the bytes OpenSSL gives the same key, which is what
// crypto-key-object.ts exports. The structures are sniffed, as OpenSSL's decoders do, not taken from the declared type.

import {
  type Asn1, BIT_STRING, DerError, INTEGER, OCTET_STRING, SEQUENCE, asBigInt, bigIntToBytes, bitString, bitStringBytes,
  bytesToBigInt, childrenOf, concatBytes, explicit, fromBase64Url, hasTag, integer, nullValue, objectId, objectIdOf,
  octetString, parseAsn1, sequence, toBase64Url
} from './crypto-asn1.js'
import {
  type Curve, curveByJwk, curveByOid, decodePoint, ed25519PublicKey, encodePoint, isValidScalar, publicPoint, x25519PublicKey
} from './crypto-curves.js'
import { CURVE448, ML_DSA, curve448PublicKey, isPqKind } from './crypto-pq-algorithms.js'
import { type PqKey, PqKeyError, encodePqJwk, encodePqPkcs8, encodePqSpki, pqFromPkcs8, pqFromPublic, pqKindByOid } from './crypto-pq-encoding.js'

const OID = {
  rsa: '1.2.840.113549.1.1.1',
  rsaPss: '1.2.840.113549.1.1.10',
  mgf1: '1.2.840.113549.1.1.8',
  ec: '1.2.840.10045.2.1',
  ed25519: '1.3.101.112',
  x25519: '1.3.101.110',
  ed448: '1.3.101.113',
  x448: '1.3.101.111'
}

/** The key types OpenSSL has and this build does not read, by the object identifier of their algorithm. */
const REFUSED_ALGORITHMS: Record<string, string> = {
  '1.2.840.10040.4.1': 'dsa',
  '1.2.840.113549.1.3.1': 'dh',
  '1.2.840.10046.2.1': 'dh'
}

const HASH_OIDS: Record<string, string> = {
  sha1: '1.3.14.3.2.26',
  sha224: '2.16.840.1.101.3.4.2.4',
  sha256: '2.16.840.1.101.3.4.2.1',
  sha384: '2.16.840.1.101.3.4.2.2',
  sha512: '2.16.840.1.101.3.4.2.3',
  'sha512-224': '2.16.840.1.101.3.4.2.5',
  'sha512-256': '2.16.840.1.101.3.4.2.6',
  'sha3-224': '2.16.840.1.101.3.4.2.7',
  'sha3-256': '2.16.840.1.101.3.4.2.8',
  'sha3-384': '2.16.840.1.101.3.4.2.9',
  'sha3-512': '2.16.840.1.101.3.4.2.10'
}

/** A key in a form this build cannot hold: a type or a curve OpenSSL has and the shim does not build. `algorithm` names the type where the key is of one (`'ed448'`). */
export class UnsupportedKeyError extends Error {
  readonly algorithm: string | undefined

  constructor (message: string, algorithm?: string) {
    super(message)
    this.algorithm = algorithm
  }
}

/** Bytes that name no key of any form: a structure none of the decoders knows. */
export class UnrecognisedKeyError extends Error {}

export interface PssParams { hash: string, mgf1Hash: string, saltLength: number }
export interface RsaSecret { d: bigint, p: bigint, q: bigint, dp: bigint, dq: bigint, qi: bigint }

interface RsaKeyOf<Kind extends string> { kind: Kind, n: bigint, e: bigint, pss?: PssParams, secret?: RsaSecret }
export type RsaKey = RsaKeyOf<'rsa'> | RsaKeyOf<'rsa-pss'>
/** `point` is the public point as the key carries it: uncompressed, compressed or hybrid, and written back the same. */
export interface EcKey { kind: 'ec', curve: Curve, point: Uint8Array, d?: Uint8Array }
interface OkpKeyOf<Kind extends string> { kind: Kind, publicKey: Uint8Array, seed?: Uint8Array }
export type OkpKey = OkpKeyOf<'ed25519'> | OkpKeyOf<'x25519'> | OkpKeyOf<'ed448'> | OkpKeyOf<'x448'>
export type AsymmetricKey = RsaKey | EcKey | OkpKey | PqKey

const OKP_KINDS = ['ed25519', 'x25519', 'ed448', 'x448'] as const
export const isOkpKey = (key: AsymmetricKey): key is OkpKey => (OKP_KINDS as readonly string[]).includes(key.kind)
export const isPqKey = (key: AsymmetricKey): key is PqKey => isPqKind(key.kind)

export function hasPrivatePart (key: AsymmetricKey): boolean {
  if (key.kind === 'ec') return key.d !== undefined
  if (isOkpKey(key)) return key.seed !== undefined
  return isPqKey(key) ? key.expanded !== undefined : key.secret !== undefined
}

/** The same key without its private part. */
export function publicPart (key: AsymmetricKey): AsymmetricKey {
  if (key.kind === 'ec') return { kind: 'ec', curve: key.curve, point: key.point }
  if (isOkpKey(key) || isPqKey(key)) return { kind: key.kind, publicKey: key.publicKey } as AsymmetricKey
  return key.pss === undefined ? { kind: key.kind, n: key.n, e: key.e } : { kind: key.kind, n: key.n, e: key.e, pss: key.pss }
}

/** `asymmetricKeyDetails`, in Node's order of fields. */
export function keyDetails (key: AsymmetricKey): Record<string, unknown> {
  if (key.kind === 'ec') return { namedCurve: key.curve.name }
  if (isOkpKey(key) || isPqKey(key)) return {}
  const details: Record<string, unknown> = { modulusLength: key.n.toString(2).length, publicExponent: key.e }
  if (key.pss !== undefined) {
    details.hashAlgorithm = key.pss.hash
    details.mgf1HashAlgorithm = key.pss.mgf1Hash
    details.saltLength = key.pss.saltLength
  }
  return details
}

/** Whether two keys have the same public parts, and the same signature parameters where they have any. */
export function samePublicKey (left: AsymmetricKey, right: AsymmetricKey): boolean {
  if (left.kind !== right.kind) return false
  const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at])
  if (left.kind === 'ec' && right.kind === 'ec') {
    const a = decodePoint(left.curve, left.point)
    const b = decodePoint(right.curve, right.point)
    return left.curve === right.curve && a !== undefined && b !== undefined && a.x === b.x && a.y === b.y
  }
  if ((isOkpKey(left) || isPqKey(left)) && (isOkpKey(right) || isPqKey(right))) return same(left.publicKey, right.publicKey)
  if ((left.kind === 'rsa' || left.kind === 'rsa-pss') && (right.kind === 'rsa' || right.kind === 'rsa-pss')) {
    const a = left.pss
    const b = right.pss
    const sameParams = a === undefined || b === undefined ? a === b : a.hash === b.hash && a.mgf1Hash === b.mgf1Hash && a.saltLength === b.saltLength
    return left.n === right.n && left.e === right.e && sameParams
  }
  return false
}

// ---------------------------------------------------------------------------------------------------- encoding

function pssParams (params: PssParams): Uint8Array {
  const hashId = (name: string): Uint8Array => sequence(objectId(HASH_OIDS[name] ?? name), nullValue())
  const parts: Uint8Array[] = []
  if (params.hash !== 'sha1') parts.push(explicit(0, hashId(params.hash)))
  if (params.mgf1Hash !== 'sha1') parts.push(explicit(1, sequence(objectId(OID.mgf1), hashId(params.mgf1Hash))))
  if (params.saltLength !== 20) parts.push(explicit(2, integer(BigInt(params.saltLength))))
  return sequence(...parts)
}

function algorithmIdentifier (key: AsymmetricKey): Uint8Array {
  if (key.kind === 'rsa') return sequence(objectId(OID.rsa), nullValue())
  if (key.kind === 'rsa-pss') return key.pss === undefined ? sequence(objectId(OID.rsaPss)) : sequence(objectId(OID.rsaPss), pssParams(key.pss))
  if (key.kind === 'ec') return sequence(objectId(OID.ec), objectId(key.curve.oid))
  return sequence(objectId(OID[(key as OkpKey).kind]))
}

export function encodeRsaPublic (key: RsaKey): Uint8Array {
  return sequence(integer(key.n), integer(key.e))
}

export function encodeRsaPrivate (key: RsaKey): Uint8Array {
  const { d, p, q, dp, dq, qi } = key.secret!
  return sequence(integer(0n), integer(key.n), integer(key.e), integer(d), integer(p), integer(q), integer(dp), integer(dq), integer(qi))
}

function sec1Body (key: EcKey, withCurve: boolean): Uint8Array {
  const parts = [integer(1n), octetString(key.d!)]
  if (withCurve) parts.push(explicit(0, objectId(key.curve.oid)))
  parts.push(explicit(1, bitString(key.point)))
  return sequence(...parts)
}

export const encodeSec1 = (key: EcKey): Uint8Array => sec1Body(key, true)

export function encodeSpki (key: AsymmetricKey): Uint8Array {
  if (isPqKey(key)) return encodePqSpki(key)
  const body = key.kind === 'ec' ? key.point : isOkpKey(key) ? key.publicKey : encodeRsaPublic(key)
  return sequence(algorithmIdentifier(key), bitString(body))
}

export function encodePkcs8 (key: AsymmetricKey): Uint8Array {
  if (isPqKey(key)) return encodePqPkcs8(key)
  const body = key.kind === 'ec'
    ? sec1Body(key, false)
    : isOkpKey(key) ? octetString(key.seed!) : encodeRsaPrivate(key)
  return sequence(integer(0n), algorithmIdentifier(key), octetString(body))
}

const b64 = (value: bigint, length?: number): string => toBase64Url(bigIntToBytes(value, length))

/** The JWK of a key, its members in the order Node writes them; `undefined` for a key type JWK has no form for. */
export function encodeJwk (key: AsymmetricKey): Record<string, string> | undefined {
  if (key.kind === 'rsa') {
    const jwk: Record<string, string> = { kty: 'RSA', n: b64(key.n), e: b64(key.e) }
    if (key.secret !== undefined) {
      const { d, p, q, dp, dq, qi } = key.secret
      Object.assign(jwk, { d: b64(d), p: b64(p), q: b64(q), dp: b64(dp), dq: b64(dq), qi: b64(qi) })
    }
    return jwk
  }
  if (key.kind === 'ec') {
    const point = decodePoint(key.curve, key.point)!
    const jwk: Record<string, string> = { kty: 'EC', x: b64(point.x, key.curve.size), y: b64(point.y, key.curve.size), crv: key.curve.jwk }
    if (key.d !== undefined) jwk.d = toBase64Url(key.d)
    return jwk
  }
  if (isOkpKey(key)) {
    const crv = JWK_CURVES[key.kind]
    return key.seed === undefined ? { crv, x: toBase64Url(key.publicKey), kty: 'OKP' } : { crv, d: toBase64Url(key.seed), x: toBase64Url(key.publicKey), kty: 'OKP' }
  }
  return isPqKey(key) ? encodePqJwk(key) : undefined
}

const JWK_CURVES = { ed25519: 'Ed25519', x25519: 'X25519', ed448: 'Ed448', x448: 'X448' } as const

// ---------------------------------------------------------------------------------------------------- decoding

function hashNameOf (algorithm: Asn1 | undefined): string {
  const oid = algorithm === undefined ? undefined : childrenOf(algorithm)[0]
  if (!hasTag(oid, 0x06)) throw new UnrecognisedKeyError('hash')
  const text = objectIdOf(oid)
  const name = Object.keys(HASH_OIDS).find((candidate) => HASH_OIDS[candidate] === text)
  if (name === undefined) throw new UnsupportedKeyError(`the hash ${text}`)
  return name
}

/** The RSASSA-PSS parameters: each field absent stands for its default (SHA-1, MGF1 with SHA-1, a salt of 20 bytes). */
function readPssParams (node: Asn1): PssParams {
  const params: PssParams = { hash: 'sha1', mgf1Hash: 'sha1', saltLength: 20 }
  for (const field of childrenOf(node)) {
    const inner = childrenOf(field)[0]
    if (field.tag === 0xa0) params.hash = hashNameOf(inner)
    else if (field.tag === 0xa1) params.mgf1Hash = hashNameOf(childrenOf(inner ?? field)[1])
    else if (field.tag === 0xa2 && inner !== undefined) params.saltLength = Number(asBigInt(inner))
  }
  return params
}

function readRsaPublic (node: Asn1): { n: bigint, e: bigint } {
  const [n, e] = childrenOf(node)
  if (!hasTag(n, INTEGER) || !hasTag(e, INTEGER)) throw new UnrecognisedKeyError('rsa')
  return { n: asBigInt(n), e: asBigInt(e) }
}

function rsaFrom (kind: 'rsa' | 'rsa-pss', pss: PssParams | undefined, parts: { n: bigint, e: bigint }, secret?: RsaSecret): RsaKey {
  const key: RsaKey = { kind, n: parts.n, e: parts.e }
  if (pss !== undefined) key.pss = pss
  if (secret !== undefined) key.secret = secret
  return key
}

function readRsaPrivate (node: Asn1): { n: bigint, e: bigint, secret: RsaSecret } {
  const parts = childrenOf(node)
  if (parts.length !== 9 || !parts.every((part) => part.tag === INTEGER)) throw new UnrecognisedKeyError('rsa')
  const [, n, e, d, p, q, dp, dq, qi] = parts.map(asBigInt) as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint]
  return { n, e, secret: { d, p, q, dp, dq, qi } }
}

function ecFrom (curve: Curve, point: Uint8Array | undefined, d: Uint8Array | undefined): EcKey {
  if (d !== undefined && !isValidScalar(curve, d)) throw new UnrecognisedKeyError('ec private scalar')
  const scalar = d === undefined ? undefined : concatBytes(new Uint8Array(Math.max(0, curve.size - d.length)), d)
  const encoded = point ?? publicPoint(curve, scalar!)
  if (decodePoint(curve, encoded) === undefined) throw new UnrecognisedKeyError('ec point')
  return scalar === undefined ? { kind: 'ec', curve, point: encoded } : { kind: 'ec', curve, point: encoded, d: scalar }
}

const OKP_LENGTHS = { ed25519: 32, x25519: 32, ...CURVE448 } as const

function okpFrom (kind: OkpKey['kind'], publicKey: Uint8Array | undefined, seed: Uint8Array | undefined): OkpKey {
  if (seed !== undefined && seed.length !== OKP_LENGTHS[kind]) throw new UnrecognisedKeyError('okp private')
  if (publicKey !== undefined && publicKey.length !== OKP_LENGTHS[kind]) throw new UnrecognisedKeyError('okp public')
  const derived = publicKey ?? (kind === 'ed25519' ? ed25519PublicKey(seed!) : kind === 'x25519' ? x25519PublicKey(seed!) : curve448PublicKey(kind, seed!))
  return seed === undefined ? { kind, publicKey: derived } : { kind, publicKey: derived, seed }
}

const okpKindByOid = (oid: string): OkpKey['kind'] | undefined => OKP_KINDS.find((kind) => OID[kind] === oid)

function curveOf (parameters: Asn1 | undefined): Curve {
  if (!hasTag(parameters, 0x06)) throw new UnsupportedKeyError('an EC key with explicit curve parameters')
  const oid = objectIdOf(parameters)
  const curve = curveByOid(oid)
  if (curve === undefined) throw new UnsupportedKeyError(`the curve ${oid}`)
  return curve
}

/** The algorithm of an AlgorithmIdentifier: its object identifier and its parameters, if any. */
function readAlgorithm (node: Asn1): { oid: string, parameters: Asn1 | undefined } {
  const [oid, parameters] = childrenOf(node)
  if (!hasTag(oid, 0x06)) throw new UnrecognisedKeyError('algorithm')
  return { oid: objectIdOf(oid), parameters }
}

function refuseOtherType (oid: string): never {
  const name = REFUSED_ALGORITHMS[oid]
  if (name !== undefined) throw new UnsupportedKeyError(`${name} keys`, name)
  throw new UnrecognisedKeyError(`algorithm ${oid}`)
}

function readSpki (parts: Asn1[]): AsymmetricKey {
  const { oid, parameters } = readAlgorithm(parts[0]!)
  const bytes = bitStringBytes(parts[1]!)
  if (oid === OID.rsa) return rsaFrom('rsa', undefined, readRsaPublic(parseAsn1(bytes)))
  if (oid === OID.rsaPss) return rsaFrom('rsa-pss', hasTag(parameters, SEQUENCE) ? readPssParams(parameters) : undefined, readRsaPublic(parseAsn1(bytes)))
  if (oid === OID.ec) return ecFrom(curveOf(parameters), bytes, undefined)
  const okp = okpKindByOid(oid)
  if (okp !== undefined) return okpFrom(okp, bytes, undefined)
  const pq = pqKindByOid(oid)
  if (pq !== undefined) return pqFromPublic(pq, bytes)
  return refuseOtherType(oid)
}

function readSec1 (parts: Asn1[], curve: Curve | undefined): AsymmetricKey {
  const d = parts[1]!.content
  let point: Uint8Array | undefined
  for (const field of parts.slice(2)) {
    const inner = childrenOf(field)[0]
    if (field.tag === 0xa0 && curve === undefined) curve = curveOf(inner)
    else if (field.tag === 0xa1 && hasTag(inner, BIT_STRING)) point = bitStringBytes(inner)
  }
  if (curve === undefined) throw new UnrecognisedKeyError('ec curve')
  return ecFrom(curve, point, d)
}

function readPkcs8 (parts: Asn1[]): AsymmetricKey {
  const { oid, parameters } = readAlgorithm(parts[1]!)
  const payload = parts[2]!.content
  if (oid === OID.rsa) { const rsa = readRsaPrivate(parseAsn1(payload)); return rsaFrom('rsa', undefined, rsa, rsa.secret) }
  if (oid === OID.rsaPss) {
    const rsa = readRsaPrivate(parseAsn1(payload))
    return rsaFrom('rsa-pss', hasTag(parameters, SEQUENCE) ? readPssParams(parameters) : undefined, rsa, rsa.secret)
  }
  if (oid === OID.ec) {
    const inner = childrenOf(parseAsn1(payload))
    if (!hasTag(inner[0], INTEGER) || !hasTag(inner[1], OCTET_STRING)) throw new UnrecognisedKeyError('ec private key')
    return readSec1(inner, hasTag(parameters, 0x06) ? curveOf(parameters) : undefined)
  }
  const okp = okpKindByOid(oid)
  if (okp !== undefined) {
    const seed = parseAsn1(payload)
    if (seed.tag !== OCTET_STRING) throw new UnrecognisedKeyError('okp private key')
    return okpFrom(okp, undefined, seed.content)
  }
  const pq = pqKindByOid(oid)
  if (pq !== undefined) return pqFromPkcs8(pq, payload)
  return refuseOtherType(oid)
}

/** The SubjectPublicKeyInfo of an X.509 certificate's TBSCertificate: after the optional version, serial, algorithm, issuer, validity, subject. */
function spkiOfCertificate (tbs: Asn1): Asn1 {
  const fields = childrenOf(tbs)
  const first = fields[0]?.tag === 0xa0 ? 1 : 0
  const spki = fields[first + 5]
  if (!hasTag(spki, SEQUENCE)) throw new UnrecognisedKeyError('certificate')
  return spki
}

/** What the DER bytes of a key hold: the key, or that it is an encrypted PKCS#8 (read by crypto-key-encryption.ts). */
export type DecodedDer = { key: AsymmetricKey, form: 'spki' | 'other' } | { encrypted: Uint8Array }

/** Any of SPKI, RSAPublicKey, PKCS#8, PKCS#1 RSAPrivateKey, SEC1 ECPrivateKey, an encrypted PKCS#8 and an X.509 certificate. */
export function decodeAsymmetricDer (der: Uint8Array): DecodedDer {
  let root: Asn1
  try { root = parseAsn1(der) } catch (error) { if (error instanceof DerError) throw new UnrecognisedKeyError('der'); throw error }
  if (root.tag !== SEQUENCE) throw new UnrecognisedKeyError('der')
  try {
    const parts = childrenOf(root)
    const [a, b, c] = parts
    if (parts.length === 2 && hasTag(a, SEQUENCE) && hasTag(b, BIT_STRING)) return { key: readSpki(parts), form: 'spki' }
    if (parts.length >= 3 && hasTag(a, INTEGER) && hasTag(b, SEQUENCE) && hasTag(c, OCTET_STRING)) return { key: readPkcs8(parts), form: 'other' }
    if (parts.length === 2 && hasTag(a, SEQUENCE) && hasTag(b, OCTET_STRING)) return { encrypted: der }
    if (parts.length === 2 && hasTag(a, INTEGER) && hasTag(b, INTEGER)) { const rsa = readRsaPublic(root); return { key: rsaFrom('rsa', undefined, rsa), form: 'other' } }
    if (parts.length === 9 && parts.every((part) => part.tag === INTEGER)) { const rsa = readRsaPrivate(root); return { key: rsaFrom('rsa', undefined, rsa, rsa.secret), form: 'other' } }
    if (parts.length >= 2 && hasTag(a, INTEGER) && hasTag(b, OCTET_STRING)) return { key: readSec1(parts, undefined), form: 'other' }
    if (parts.length === 3 && hasTag(a, SEQUENCE) && hasTag(b, SEQUENCE) && hasTag(c, BIT_STRING)) {
      return { key: readSpki(childrenOf(spkiOfCertificate(a))), form: 'other' }
    }
  } catch (error) {
    if (error instanceof DerError) throw new UnrecognisedKeyError('der')
    throw error
  }
  throw new UnrecognisedKeyError('der')
}

/** The errors a JWK that is no key raises, made by crypto-key-object.ts in Node's words. */
export interface JwkFailures {
  /** Called when `value` is not a string: Node's ERR_INVALID_ARG_TYPE for `key.<name>`. */
  missing: (name: string, value: unknown) => Error
  /** Called when the members do not make a key: ERR_CRYPTO_INVALID_JWK with Node's text. */
  invalid: (text: string) => Error
  /** Called for a `crv` (or `kty`) that is none of the supported: ERR_INVALID_ARG_VALUE. */
  unsupportedValue: (name: string, value: unknown) => Error
}

/** The key a JWK holds. `wantPrivate` asks for the private members, as createPrivateKey does; a private JWK read as public yields its public half. */
export function decodeJwk (jwk: Record<string, unknown>, wantPrivate: boolean, fail: JwkFailures): AsymmetricKey {
  const text = (name: string): string => {
    const value = jwk[name]
    if (typeof value !== 'string') throw fail.missing(name, value)
    return value
  }
  const number = (name: string): bigint => bytesToBigInt(fromBase64Url(text(name)))
  switch (jwk.kty) {
    case 'RSA': {
      const parts = { n: number('n'), e: number('e') }
      if (!wantPrivate) return rsaFrom('rsa', undefined, parts)
      return rsaFrom('rsa', undefined, parts, { d: number('d'), p: number('p'), q: number('q'), dp: number('dp'), dq: number('dq'), qi: number('qi') })
    }
    case 'EC': {
      const crv = jwk.crv
      const curve = curveByJwk(crv)
      if (curve === undefined) throw fail.unsupportedValue('crv', crv)
      const x = text('x')
      const y = text('y')
      const d = wantPrivate ? text('d') : undefined
      const point = encodePoint(curve, bytesToBigInt(fromBase64Url(x)), bytesToBigInt(fromBase64Url(y)), 'uncompressed')
      try { return ecFrom(curve, point, d === undefined ? undefined : fromBase64Url(d)) } catch { throw fail.invalid('Invalid JWK EC key') }
    }
    case 'OKP': {
      const crv = jwk.crv
      const kind = OKP_KINDS.find((candidate) => JWK_CURVES[candidate] === crv)
      const x = fromBase64Url(text('x'))
      const d = wantPrivate ? fromBase64Url(text('d')) : undefined
      if (kind === undefined) throw fail.invalid('Invalid JWK data')
      try { return okpFrom(kind, d === undefined ? x : undefined, d) } catch { throw fail.invalid('Invalid JWK data') }
    }
    case 'AKP': {
      const alg = jwk.alg
      const kind = (Object.keys(ML_DSA) as Array<keyof typeof ML_DSA>).find((candidate) => ML_DSA[candidate].name === alg)
      if (kind === undefined) throw fail.unsupportedValue('alg', alg)
      const pub = fromBase64Url(text('pub'))
      // The public half of a private JWK is read from its seed, as Node reads it: `pub` is required and not compared.
      try {
        if (!wantPrivate) return pqFromPublic(kind, pub)
        return pqFromPkcs8(kind, concatBytes(Uint8Array.of(0x80, 32), fromBase64Url(text('priv'))))
      } catch (error) {
        if (error instanceof PqKeyError) throw fail.invalid('Invalid JWK data')
        throw error
      }
    }
    default:
      throw fail.unsupportedValue('kty', jwk.kty)
  }
}

