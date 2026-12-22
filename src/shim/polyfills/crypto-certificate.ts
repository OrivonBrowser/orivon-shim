// `crypto.Certificate`: the three calls on a SPKAC, the signed public key and challenge an HTML `<keygen>` element sent.
// Node reads it through OpenSSL's `NETSCAPE_SPKI_b64_decode`: base64 text (decoded as OpenSSL's `EVP_DecodeBlock` decodes
// it, so leading and trailing blanks go, and `=` reads as a zero), then a `SEQUENCE` of the public key and challenge,
// the signature algorithm and the signature. This file reads that structure as the template parser does, takes the
// challenge out as UTF-8 (an IA5String's bytes read as Latin-1), writes the key as the PEM `PEM_write_bio_PUBKEY` makes,
// and checks the signature with the key's own arithmetic (crypto-rsa-signature.ts, crypto-ecdsa.ts, crypto-eddsa.ts).
// What fails to read answers `''` for the two exports and `false` for the check, as Node does; a key type or a signature
// this build cannot compute is refused by name. Not constant-time: README.md's Design notes on T26 say what grade
// `crypto` is.

import { Buffer } from 'buffer'
import { refuseShim } from '../errors.js'
import { bytesOf } from './crypto-bytes.js'
import {
  type Asn1, BIT_STRING, DerError, INTEGER, OBJECT_ID, SEQUENCE, asBigInt, bitString, checkAny, childrenOf, element, objectIdOf, readAsn1, sequence, writePem
} from './crypto-asn1.js'
import { verifyEcdsa } from './crypto-ecdsa.js'
import { verifyEd25519 } from './crypto-eddsa.js'
import { type AsymmetricKey, type PssParams, UnrecognisedKeyError, UnsupportedKeyError, decodeAsymmetricDer, encodeSpki } from './crypto-key-encoding.js'
import { ML_DSA, type MlDsaKind, SLH_DSA, type SlhDsaKind, verifyEd448, verifyPq } from './crypto-pq-algorithms.js'
import type { PqKey } from './crypto-pq-encoding.js'
import { verifyRsa } from './crypto-rsa-signature.js'
import { type DigestName, digestNamed } from './crypto-sign-digest.js'
import { JobFailure } from './crypto-sign-failure.js'

const IA5_STRING = 0x16
const OID = { mgf1: '1.2.840.113549.1.1.8', rsaPss: '1.2.840.113549.1.1.10' }

// ---------------------------------------------------------------------------------------------------- base64, as OpenSSL reads it

const BLANK = 0xe0
const NOT_BASE64 = 0xf3

/** OpenSSL's `data_ascii2bin`: a digit's value, `=` as 0, the blanks, line ends and `-` as marks, anything else 0xff. */
function base64Value (byte: number): number {
  if (byte >= 0x41 && byte <= 0x5a) return byte - 0x41
  if (byte >= 0x61 && byte <= 0x7a) return byte - 0x61 + 26
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30 + 52
  switch (byte) {
    case 0x2b: return 62
    case 0x2f: return 63
    case 0x3d: return 0
    case 0x09: case 0x20: return BLANK
    case 0x0a: return 0xf0
    case 0x0d: return 0xf1
    case 0x2d: return 0xf2
    default: return 0xff
  }
}

const isMark = (value: number): boolean => (value | 0x13) === NOT_BASE64

/** `EVP_DecodeBlock`: the bytes of `text`, padding included as zero bytes, or `undefined` where OpenSSL answers -1. */
function decodeBlock (text: Uint8Array): Uint8Array | undefined {
  let start = 0
  let end = text.length
  while (end > start && base64Value(text[start]!) === BLANK) start++
  while (end - start > 3 && isMark(base64Value(text[end - 1]!))) end--
  if ((end - start) % 4 !== 0) return undefined
  const out = new Uint8Array(((end - start) / 4) * 3)
  for (let at = start, to = 0; at < end; at += 4, to += 3) {
    const a = base64Value(text[at]!)
    const b = base64Value(text[at + 1]!)
    const c = base64Value(text[at + 2]!)
    const d = base64Value(text[at + 3]!)
    if (((a | b | c | d) & 0x80) !== 0) return undefined
    const word = (a << 18) | (b << 12) | (c << 6) | d
    out[to] = (word >> 16) & 0xff
    out[to + 1] = (word >> 8) & 0xff
    out[to + 2] = word & 0xff
  }
  return out
}

// ---------------------------------------------------------------------------------------------------- the structure

interface Spkac {
  /** The DER of the `SubjectPublicKeyInfo`, its key bits read as OpenSSL reads a BIT STRING (the unused bits cleared). */
  spki: Uint8Array
  publicKeyAlgorithm: string
  publicKeyParameters: Asn1 | undefined
  /** The challenge's bytes. */
  challenge: Uint8Array
  /** The DER of the `PublicKeyAndChallenge`, which the signature covers. */
  signed: Uint8Array
  signatureAlgorithm: { oid: string, parameters: Asn1 | undefined }
  signature: Uint8Array
  signatureUnusedBits: number
}

const fail = (): never => { throw new DerError('spkac') }

/** The children of a constructed element of `tag`, each one required in turn: the template parser's `SEQUENCE`. */
function sequenceOf (node: Asn1 | undefined, count: number): Asn1[] {
  if (node === undefined || node.tag !== SEQUENCE) return fail()
  const parts = childrenOf(node)
  return parts.length === count ? parts : fail()
}

/** An `AlgorithmIdentifier`: an object identifier and, optionally, one parameter of any kind. */
function algorithmOf (node: Asn1 | undefined): { oid: string, parameters: Asn1 | undefined } {
  if (node === undefined || node.tag !== SEQUENCE) return fail()
  const [oid, parameters, ...rest] = childrenOf(node)
  if (oid === undefined || oid.tag !== OBJECT_ID || rest.length > 0) return fail()
  checkAny(parameters)
  return { oid: objectIdOf(oid), parameters }
}

/** A BIT STRING's bits-left count and bytes, the last byte cleared below the bits it holds, as `c2i_ASN1_BIT_STRING` does. */
function bitsOf (node: Asn1 | undefined): { unused: number, bytes: Uint8Array } {
  if (node === undefined || node.tag !== BIT_STRING || node.content.length < 1 || node.content[0]! > 7) return fail()
  const unused = node.content[0]!
  const bytes = node.content.slice(1)
  if (bytes.length > 0) bytes[bytes.length - 1] = bytes[bytes.length - 1]! & (0xff << unused)
  return { unused, bytes }
}

/** `NETSCAPE_SPKI_b64_decode`: the SPKAC `text` holds, or `undefined` where it is not one. Bytes after the structure are ignored. */
function readSpkac (text: Uint8Array): Spkac | undefined {
  const der = decodeBlock(text)
  if (der === undefined) return undefined
  try {
    const [pair, signatureAlgorithm, signature] = sequenceOf(readAsn1(der).node, 3) as [Asn1, Asn1, Asn1]
    const [publicKeyInfo, challenge] = sequenceOf(pair, 2) as [Asn1, Asn1]
    const [algorithm, keyBits] = sequenceOf(publicKeyInfo, 2) as [Asn1, Asn1]
    if (challenge.tag !== IA5_STRING) return undefined
    const key = bitsOf(keyBits)
    const sig = bitsOf(signature)
    const keyAlgorithm = algorithmOf(algorithm)
    return {
      spki: sequence(element(SEQUENCE, algorithm.content), bitString(key.bytes)),
      publicKeyAlgorithm: keyAlgorithm.oid,
      publicKeyParameters: keyAlgorithm.parameters,
      challenge: challenge.content,
      signed: element(SEQUENCE, pair.content),
      signatureAlgorithm: algorithmOf(signatureAlgorithm),
      signature: sig.bytes,
      signatureUnusedBits: sig.unused
    }
  } catch (error) {
    if (error instanceof DerError) return undefined
    throw error
  }
}

// ---------------------------------------------------------------------------------------------------- the key

type KeyRead = { key: AsymmetricKey } | { unsupported: string } | undefined

/** Key types OpenSSL 3.5 reads as a public key that this build does not hold: ML-DSA, SLH-DSA and ML-KEM (the others the key reader names). */
function heldByOpenssl (oid: string): boolean {
  return /^2\.16\.840\.1\.101\.3\.4\.3\.(1[7-9]|2\d|30|31)$/.test(oid) || /^2\.16\.840\.1\.101\.3\.4\.4\.[1-3]$/.test(oid)
}

const EC_PUBLIC_KEY = '1.2.840.10045.2.1'

/** Whether the parameters of an EC key are an `ECParameters` structure OpenSSL reads (its version, 1, first), as against bytes it cannot read as any curve. */
function explicitCurve (parameters: Asn1 | undefined): boolean {
  if (parameters === undefined || parameters.tag !== SEQUENCE) return false
  const [version] = childrenOf(parameters)
  return version !== undefined && version.tag === INTEGER && asBigInt(version) === 1n
}

/** The public key of the SPKAC: the key; `undefined` where OpenSSL cannot read one; `unsupported` for a key it reads and this build cannot hold. */
function readKey (spkac: Spkac): KeyRead {
  try {
    const decoded = decodeAsymmetricDer(spkac.spki)
    return 'key' in decoded ? { key: decoded.key } : undefined
  } catch (error) {
    if (error instanceof UnsupportedKeyError) {
      // An EC key whose parameters are neither a curve's name nor a curve's definition is no key to OpenSSL.
      const parameters = spkac.publicKeyParameters
      if (spkac.publicKeyAlgorithm === EC_PUBLIC_KEY && parameters?.tag !== OBJECT_ID && !explicitCurve(parameters)) return undefined
      return { unsupported: error.message }
    }
    if (error instanceof UnrecognisedKeyError) return heldByOpenssl(spkac.publicKeyAlgorithm) ? { unsupported: 'this type of key' } : undefined
    throw error
  }
}

const refuseKey = (api: string, what: string): Error => refuseShim(api, 'unimplemented', `${api}: the public key is ${what}, a key type this build does not hold. See README.md of src/shim/polyfills/ for the key types it reads.`)

// ---------------------------------------------------------------------------------------------------- the signature

type Family = 'rsa' | 'ecdsa' | 'ed25519' | 'ed448' | 'pq' | 'rsa-pss' | 'other'
interface SignatureKind { family: Family, digest?: DigestName | 'unbuilt', kind?: MlDsaKind | SlhDsaKind }

/** The signature algorithms OpenSSL's table pairs with a digest and a key type, and verifies. Any other object identifier is a signature that does not verify. */
const SIGNATURES = new Map<string, SignatureKind>([
  ['1.2.840.113549.1.1.4', { family: 'rsa', digest: 'md5' }], ['1.3.14.3.2.3', { family: 'rsa', digest: 'md5' }],
  ['1.2.840.113549.1.1.5', { family: 'rsa', digest: 'sha1' }], ['1.3.14.3.2.29', { family: 'rsa', digest: 'sha1' }],
  ['1.2.840.113549.1.1.14', { family: 'rsa', digest: 'sha224' }], ['1.2.840.113549.1.1.11', { family: 'rsa', digest: 'sha256' }],
  ['1.2.840.113549.1.1.12', { family: 'rsa', digest: 'sha384' }], ['1.2.840.113549.1.1.13', { family: 'rsa', digest: 'sha512' }],
  ['1.3.36.3.3.1.2', { family: 'rsa', digest: 'ripemd160' }],
  ['2.16.840.1.101.3.4.3.13', { family: 'rsa', digest: 'unbuilt' }], ['2.16.840.1.101.3.4.3.14', { family: 'rsa', digest: 'unbuilt' }],
  ['2.16.840.1.101.3.4.3.15', { family: 'rsa', digest: 'unbuilt' }], ['2.16.840.1.101.3.4.3.16', { family: 'rsa', digest: 'unbuilt' }],
  ['1.2.840.10045.4.1', { family: 'ecdsa', digest: 'sha1' }], ['1.2.840.10045.4.3.1', { family: 'ecdsa', digest: 'sha224' }],
  ['1.2.840.10045.4.3.2', { family: 'ecdsa', digest: 'sha256' }], ['1.2.840.10045.4.3.3', { family: 'ecdsa', digest: 'sha384' }],
  ['1.2.840.10045.4.3.4', { family: 'ecdsa', digest: 'sha512' }],
  ['2.16.840.1.101.3.4.3.9', { family: 'ecdsa', digest: 'unbuilt' }], ['2.16.840.1.101.3.4.3.10', { family: 'ecdsa', digest: 'unbuilt' }],
  ['2.16.840.1.101.3.4.3.11', { family: 'ecdsa', digest: 'unbuilt' }], ['2.16.840.1.101.3.4.3.12', { family: 'ecdsa', digest: 'unbuilt' }],
  ['1.3.101.112', { family: 'ed25519' }],
  [OID.rsaPss, { family: 'rsa-pss' }],
  // Signatures OpenSSL checks with keys this build does not hold (Ed448, DSA, ML-DSA, SLH-DSA).
  ['1.3.101.113', { family: 'ed448' }], ['1.2.840.10040.4.3', { family: 'other' }],
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((last): [string, SignatureKind] => [`2.16.840.1.101.3.4.3.${last}`, { family: 'other' }]),
  ...[...Object.entries(ML_DSA), ...Object.entries(SLH_DSA)].map(([name, { oid }]): [string, SignatureKind] => [`2.16.840.1.101.3.4.${oid}`, { family: 'pq', kind: name as MlDsaKind | SlhDsaKind }])
])

/** The digests an RSASSA-PSS parameter block names, by object identifier; the rest are digests OpenSSL has and this build does not compute. */
const PSS_HASHES = new Map<string, DigestName | 'unbuilt'>([
  ['1.2.840.113549.2.5', 'md5'], ['1.3.14.3.2.26', 'sha1'], ['2.16.840.1.101.3.4.2.4', 'sha224'], ['2.16.840.1.101.3.4.2.1', 'sha256'],
  ['2.16.840.1.101.3.4.2.2', 'sha384'], ['2.16.840.1.101.3.4.2.3', 'sha512'], ['1.3.36.3.2.1', 'ripemd160'],
  ['2.16.840.1.101.3.4.2.5', 'unbuilt'], ['2.16.840.1.101.3.4.2.6', 'unbuilt'], ['2.16.840.1.101.3.4.2.7', 'unbuilt'],
  ['2.16.840.1.101.3.4.2.8', 'unbuilt'], ['2.16.840.1.101.3.4.2.9', 'unbuilt'], ['2.16.840.1.101.3.4.2.10', 'unbuilt']
])

/** A hash `AlgorithmIdentifier` inside PSS parameters: its object identifier, with no parameter or a NULL. */
function hashOf (node: Asn1 | undefined): DigestName | 'unbuilt' {
  const { oid, parameters } = algorithmOf(node)
  if (parameters !== undefined && !(parameters.tag === 0x05 && parameters.content.length === 0)) return fail()
  return PSS_HASHES.get(oid) ?? fail()
}

/** The one explicit `[number]` field at the front of `fields`, taken off it, or `undefined` when the next field is another. */
function takeField (fields: Asn1[], number: number): Asn1 | undefined {
  if (fields[0]?.tag !== (0xa0 | number)) return undefined
  const [wrapper] = fields.splice(0, 1)
  const inner = childrenOf(wrapper!)
  return inner.length === 1 ? inner[0] : fail()
}

/** RSASSA-PSS parameters, the defaults filled in; `unbuilt` where a digest is one this build does not compute. */
export function readPssParams (parameters: Asn1 | undefined): { hash: DigestName | 'unbuilt', mgf1Hash: DigestName | 'unbuilt', saltLength: number } {
  if (parameters === undefined || parameters.tag !== SEQUENCE) return fail()
  const fields = childrenOf(parameters)
  const hashField = takeField(fields, 0)
  const maskField = takeField(fields, 1)
  const saltField = takeField(fields, 2)
  const trailerField = takeField(fields, 3)
  if (fields.length > 0) return fail()
  let mgf1Hash: DigestName | 'unbuilt' = 'sha1'
  if (maskField !== undefined) {
    const { oid, parameters: mgfParameters } = algorithmOf(maskField)
    if (oid !== OID.mgf1) return fail()
    mgf1Hash = hashOf(mgfParameters)
  }
  const saltLength = saltField === undefined ? 20 : saltField.tag === INTEGER && saltField.content.length < 5 && (saltField.content[0]! & 0x80) === 0 ? Number(asBigInt(saltField)) : fail()
  if (trailerField !== undefined && !(trailerField.tag === INTEGER && asBigInt(trailerField) === 1n)) return fail()
  return { hash: hashField === undefined ? 'sha1' : hashOf(hashField), mgf1Hash, saltLength }
}

/**
 * Whether an RSASSA-PSS signature checks under `key`: the digest, the mask digest and the salt length come from the
 * algorithm identifier's `parameters` (`readPssParams` fails the parameters OpenSSL refuses, which is a signature that does
 * not verify), held to the restriction of a key that has one.
 */
export function verifyPss (key: AsymmetricKey, parameters: Asn1 | undefined, signed: Uint8Array, signature: Uint8Array, api: string): boolean {
  if (key.kind !== 'rsa' && key.kind !== 'rsa-pss') return false
  const params = readPssParams(parameters)
  if (params.hash === 'unbuilt' || params.mgf1Hash === 'unbuilt') {
    throw refuseShim(api, 'unimplemented', `${api}: the signature names a digest this build does not compute. It computes md5, sha1, sha224, sha256, sha384, sha512 and ripemd160.`)
  }
  const wanted: PssParams = { hash: params.hash, mgf1Hash: params.mgf1Hash, saltLength: params.saltLength }
  const own = key.pss
  if (own !== undefined && (own.hash !== wanted.hash || own.mgf1Hash !== wanted.mgf1Hash || wanted.saltLength < own.saltLength)) return false
  // The signature's parameters, and the salt length they name exactly, held as a key's restriction is.
  return verifyRsa({ kind: 'rsa-pss', n: key.n, e: key.e, pss: wanted }, undefined, signed, signature, { padding: undefined, saltLength: undefined })
}

function verifySignature (spkac: Spkac, api: string): boolean {
  const kind = SIGNATURES.get(spkac.signatureAlgorithm.oid)
  if (kind === undefined) return false
  const read = readKey(spkac)
  if (read === undefined) return false
  if ('unsupported' in read) throw refuseKey(api, read.unsupported)
  const { key } = read
  if (spkac.signatureUnusedBits !== 0) return false
  try {
    switch (kind.family) {
      case 'rsa': {
        if (key.kind !== 'rsa') return false
        if (kind.digest === 'unbuilt') throw refuseShim(api, 'unimplemented', `${api}: the signature uses a SHA-3 digest, which this build does not compute. It computes md5, sha1, sha224, sha256, sha384, sha512 and ripemd160.`)
        return verifyRsa(key, digestNamed(kind.digest!), spkac.signed, spkac.signature, { padding: undefined, saltLength: undefined })
      }
      case 'ecdsa': {
        if (key.kind !== 'ec') return false
        if (kind.digest === 'unbuilt') throw refuseShim(api, 'unimplemented', `${api}: the signature uses a SHA-3 digest, which this build does not compute. It computes md5, sha1, sha224, sha256, sha384, sha512 and ripemd160.`)
        return verifyEcdsa(key, digestNamed(kind.digest!).hash(spkac.signed), spkac.signature, 'der')
      }
      case 'ed25519': return key.kind === 'ed25519' && verifyEd25519(key.publicKey, spkac.signed, spkac.signature)
      case 'ed448': return key.kind === 'ed448' && verifyEd448(key.publicKey, spkac.signed, spkac.signature)
      case 'pq': return key.kind === kind.kind && verifyPq(kind.kind!, (key as PqKey).publicKey, spkac.signed, spkac.signature)
      case 'rsa-pss': return verifyPss(key, spkac.signatureAlgorithm.parameters, spkac.signed, spkac.signature, api)
      default: return false
    }
  } catch (error) {
    // A fault OpenSSL reports while it checks (a padding or a digest the key does not allow) is a signature that does not verify.
    if (error instanceof JobFailure || error instanceof DerError) return false
    throw error
  }
}

// ---------------------------------------------------------------------------------------------------- the members

/** What Node's `getArrayBufferOrView(spkac, 'spkac', encoding)` hands the binding: the bytes of a string in its encoding, a buffer or a view. */
const spkacBytes = (spkac: unknown, encoding: unknown): Uint8Array => bytesOf(spkac, 'spkac', encoding)

/** `Certificate.verifySpkac(spkac[, encoding])`: whether the signature checks against the SPKAC's own key; `''` for an empty argument. */
function verifySpkac (spkac: unknown, encoding?: unknown): boolean | string {
  const bytes = spkacBytes(spkac, encoding)
  if (bytes.length === 0) return ''
  const read = readSpkac(bytes)
  return read !== undefined && verifySignature(read, 'crypto.Certificate.verifySpkac')
}

/** `Certificate.exportPublicKey(spkac[, encoding])`: the public key as a PEM `Buffer`; an empty string where there is none to read. */
function exportPublicKey (spkac: unknown, encoding?: unknown): Buffer | string {
  const bytes = spkacBytes(spkac, encoding)
  if (bytes.length === 0) return ''
  const read = readSpkac(bytes)
  if (read === undefined) return ''
  const key = readKey(read)
  if (key === undefined) return ''
  if ('unsupported' in key) throw refuseKey('crypto.Certificate.exportPublicKey', key.unsupported)
  return Buffer.from(writePem('PUBLIC KEY', encodeSpki(key.key)))
}

/** `Certificate.exportChallenge(spkac[, encoding])`: the challenge string as UTF-8 in a `Buffer` (its bytes read as Latin-1); an empty string where there is none to read. */
function exportChallenge (spkac: unknown, encoding?: unknown): Buffer | string {
  const bytes = spkacBytes(spkac, encoding)
  if (bytes.length === 0) return ''
  const read = readSpkac(bytes)
  if (read === undefined) return ''
  return Buffer.from(Buffer.from(read.challenge).toString('latin1'), 'utf8')
}

/** A function, not a class, so it is called with or without `new`, as Node's is. */
export function Certificate (this: unknown): unknown {
  if (new.target === undefined) return new (Certificate as unknown as new () => object)()
  return undefined
}

Certificate.exportChallenge = exportChallenge
Certificate.exportPublicKey = exportPublicKey
Certificate.verifySpkac = verifySpkac
Certificate.prototype.verifySpkac = verifySpkac
Certificate.prototype.exportPublicKey = exportPublicKey
Certificate.prototype.exportChallenge = exportChallenge
