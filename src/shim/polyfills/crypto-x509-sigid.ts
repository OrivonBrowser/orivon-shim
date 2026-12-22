// Whether the public key of an issuing certificate is of the type the signature algorithm of the certificate it issued
// names (`check_sig_alg_match`). The signature algorithm is looked up in OpenSSL's table of signature algorithms
// (`OBJ_find_sigid_algs`): one the table does not list is no match, whatever the key. The key is the issuer's
// SubjectPublicKeyInfo as OpenSSL decodes it: a key that does not decode is no key, so no match. A key type this build
// cannot read, or a curve or hash it does not hold, leaves the question open where the signature algorithm could suit
// it, and that is refused by name, never answered by a guess.

import { Buffer } from 'buffer'
import { refuseShim } from '../errors.js'
import { objectIdOf } from './crypto-asn1.js'
import { type AsymmetricKey, UnrecognisedKeyError, UnsupportedKeyError, decodeAsymmetricDer } from './crypto-key-encoding.js'
import { decodePoint, curveByOid } from './crypto-curves.js'
import { CURVE448, isPqKind, publicKeyLength } from './crypto-pq-algorithms.js'
import { type Element, elementsIn, encodeElement } from './crypto-x509-der.js'
import { type Certificate } from './crypto-x509-parse.js'

const ML_DSA = ['ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87']
const SLH_DSA = ['sha2-128s', 'sha2-128f', 'sha2-192s', 'sha2-192f', 'sha2-256s', 'sha2-256f', 'shake-128s', 'shake-128f', 'shake-192s', 'shake-192f', 'shake-256s', 'shake-256f'].map((name) => `slh-dsa-${name}`)

/** The identifiers of the post-quantum signature algorithms (FIPS 204 and 205), which name both the signature and the key. */
const POST_QUANTUM: Array<[family: string, oid: string]> = [...ML_DSA, ...SLH_DSA].map((family, at) => [family, `2.16.840.1.101.3.4.3.${17 + at}`])

/** The families of keys each signature algorithm of OpenSSL's table suits (the table of OpenSSL 3.5, as `checkIssued` of Node 24 shows it). */
const SIGNATURE_KEYS: Record<string, readonly string[]> = {}
for (const [families, oids] of [
  [['rsa'], ['1.2.840.113549.1.1.2', '1.2.840.113549.1.1.3', '1.2.840.113549.1.1.4', '1.2.840.113549.1.1.5', '1.2.840.113549.1.1.11', '1.2.840.113549.1.1.12', '1.2.840.113549.1.1.13', '1.2.840.113549.1.1.14',
    '1.3.14.3.2.3', '1.3.14.3.2.15', '1.3.14.3.2.29', '1.3.36.3.3.1.2', '2.5.8.3.100', '2.16.840.1.101.3.4.3.13', '2.16.840.1.101.3.4.3.14', '2.16.840.1.101.3.4.3.15', '2.16.840.1.101.3.4.3.16']],
  [['rsa', 'rsa-pss'], ['1.2.840.113549.1.1.10']],
  [['dsa'], ['1.2.840.10040.4.3', '1.3.14.3.2.13', '1.3.14.3.2.27', '2.16.840.1.101.3.4.3.1', '2.16.840.1.101.3.4.3.2']],
  [['ec'], ['1.2.840.10045.4.1', '1.2.840.10045.4.2', '1.2.840.10045.4.3', '1.2.840.10045.4.3.1', '1.2.840.10045.4.3.2', '1.2.840.10045.4.3.3', '1.2.840.10045.4.3.4',
    '2.16.840.1.101.3.4.3.9', '2.16.840.1.101.3.4.3.10', '2.16.840.1.101.3.4.3.11', '2.16.840.1.101.3.4.3.12']],
  [['sm2'], ['1.2.156.10197.1.501']],
  [['ed25519'], ['1.3.101.112']],
  [['ed448'], ['1.3.101.113']]
] as Array<[string[], string[]]>) for (const oid of oids) SIGNATURE_KEYS[oid] = families
for (const [family, oid] of POST_QUANTUM) SIGNATURE_KEYS[oid] = [family]

const RSA = '1.2.840.113549.1.1.1'
const RSA_PSS = '1.2.840.113549.1.1.10'
const EC = '1.2.840.10045.2.1'
const SM2_CURVE = '1.2.156.10197.1.301'

/** The key types a SubjectPublicKeyInfo algorithm identifier makes OpenSSL read, where a signature algorithm suits any of them. */
const KEY_ALGORITHMS: Record<string, string> = {
  [RSA]: 'rsa', [RSA_PSS]: 'rsa-pss', '1.3.101.112': 'ed25519', '1.3.101.113': 'ed448', '1.2.840.10040.4.1': 'dsa', '1.3.14.3.2.12': 'dsa'
}
for (const [family, oid] of POST_QUANTUM) KEY_ALGORITHMS[oid] = family

/** The type of a key this build reads. */
const readType = (kind: AsymmetricKey['kind']): string => kind

/** The length of the public key of a type whose SubjectPublicKeyInfo holds the key's bytes and no parameters; `undefined` for another type. */
function bareKeyLength (type: string): number | undefined {
  if (type === 'ed25519') return 32
  if (type === 'ed448') return CURVE448.ed448
  return isPqKind(type) ? publicKeyLength(type) : undefined
}

const refuse = (what: string): Error => refuseShim('crypto.X509Certificate#checkIssued', 'unimplemented', `crypto.X509Certificate#checkIssued: the issuer holds ${what}, which OpenSSL reads and this build does not, so it does not guess an answer.`)

const oidOf = (algorithm: Element | undefined): string => {
  const id = algorithm === undefined ? undefined : elementsIn(algorithm.content)[0]
  return id === undefined ? '' : objectIdOf({ tag: id.tag, content: id.content })
}

/**
 * The key types the SubjectPublicKeyInfo's algorithm identifier names, as OpenSSL reads them: an elliptic curve key is of
 * type EC, or of type SM2 where its curve is the SM2 curve; explicit parameters leave both open.
 */
function keyTypes (algorithm: Element): string[] {
  const [id, parameters] = elementsIn(algorithm.content)
  const oid = objectIdOf({ tag: id!.tag, content: id!.content })
  if (oid === EC) {
    if (parameters?.tag === 0x06) return objectIdOf({ tag: parameters.tag, content: parameters.content }) === SM2_CURVE ? ['sm2'] : ['ec']
    return parameters?.tag === 0x30 ? ['ec', 'sm2'] : []
  }
  const type = KEY_ALGORITHMS[oid]
  return type === undefined ? [] : [type]
}

/** The head of the element at `at`, as the template reader of OpenSSL takes it: its tag, where its content starts, and where it ends (`'indefinite'` for a length of `80`). */
function head (bytes: Uint8Array, at: number): { tag: number, start: number, end: number | 'indefinite' } | undefined {
  const tag = bytes[at]
  let length = bytes[at + 1]
  if (tag === undefined || length === undefined || (tag & 0x1f) === 0x1f) return undefined
  let start = at + 2
  if (length === 0x80) return { tag, start, end: 'indefinite' }
  if (length > 0x80) {
    const size = length & 0x7f
    if (size > 4 || start + size > bytes.length) return undefined
    length = 0
    for (let index = 0; index < size; index++) length = length * 256 + bytes[start + index]!
    start += size
  }
  return start + length > bytes.length ? undefined : { tag, start, end: start + length }
}

/** `RSAPublicKey` as the template reads it: a SEQUENCE of two INTEGERs of any content, however their lengths are written; what follows is not read. */
function isRsaPublicKey (data: Uint8Array): boolean {
  const outer = head(data, 0)
  if (outer === undefined || outer.tag !== 0x30) return false
  const limit = outer.end === 'indefinite' ? data.length : outer.end
  let at = outer.start
  for (let count = 0; count < 2; count++) {
    const part = head(data, at)
    if (part === undefined || part.tag !== 0x02 || part.end === 'indefinite' || part.end > limit) return false
    at = part.end
  }
  return outer.end === 'indefinite' ? data[at] === 0 && data[at + 1] === 0 : at === outer.end
}

/** An RSA public key of no use, to have the algorithm identifier of an RSASSA-PSS key read by `decodeAsymmetricDer` alone. */
const PLACEHOLDER_KEY = Uint8Array.of(0x30, 6, 2, 1, 1, 2, 1, 1)

/**
 * The type of key OpenSSL decodes `spki` into, or `undefined` where it does not decode (`X509_get0_pubkey` is then NULL).
 * It reads what the BIT STRING leaves (its unused bits cleared), an RSA key as `isRsaPublicKey` does, a curve's point in
 * any of its forms, and an Ed25519, Ed448, ML-DSA or SLH-DSA key of its exact length with no parameters.
 */
function decodedType (spki: Element, types: string[]): string | undefined {
  const [algorithm, bitString] = elementsIn(spki.content)
  const [id, parameters] = elementsIn(algorithm!.content)
  const oid = objectIdOf({ tag: id!.tag, content: id!.content })
  const data = Uint8Array.from(bitString!.content.subarray(1))
  if (data.length > 0) data[data.length - 1]! &= (0xff << bitString!.content[0]!) & 0xff
  const bare = bareKeyLength(types[0]!)
  if (bare !== undefined) return parameters === undefined && data.length === bare ? types[0] : undefined
  if (oid === EC) {
    const curve = parameters!.tag === 0x06 ? curveByOid(objectIdOf({ tag: parameters!.tag, content: parameters!.content })) : undefined
    if (curve === undefined) throw refuse(`a ${types[0]!} public key of a curve this build does not hold, or of explicit curve parameters`)
    return (data.length === 1 && data[0] === 0) || decodePoint(curve, data) !== undefined ? 'ec' : undefined
  }
  if (!isRsaPublicKey(data)) return undefined
  if (oid === RSA) return 'rsa'
  // An RSASSA-PSS key: its parameters are absent or a SEQUENCE, and the ones present are read by the reader this build has.
  if (parameters !== undefined && parameters.tag !== 0x30) return undefined
  const rebuilt = encodeElement(0x30, Buffer.concat([algorithm!.der, encodeElement(0x03, Buffer.concat([Uint8Array.of(0), PLACEHOLDER_KEY]))]))
  try { const decoded = decodeAsymmetricDer(rebuilt); return 'key' in decoded ? readType(decoded.key.kind) : undefined } catch (error) {
    if (error instanceof UnrecognisedKeyError) return undefined
    if (error instanceof UnsupportedKeyError) throw refuse(`a ${types[0]!} public key it cannot read (${error.message})`)
    throw error
  }
}

/** Whether `issuer`'s key is of the type the signature algorithm of `certificate` names; a refusal where that rests on a key this build cannot read. */
export function signatureSuitsKey (certificate: Certificate, issuer: Certificate): boolean {
  const suited = SIGNATURE_KEYS[oidOf(certificate.tbsAlgorithm)]
  if (suited === undefined) return false
  const [algorithm] = elementsIn(issuer.spki.content)
  const types = keyTypes(algorithm!).filter((type) => suited.includes(type))
  if (types.length === 0) return false
  const oid = oidOf(algorithm)
  if (oid !== RSA && oid !== RSA_PSS && oid !== EC && bareKeyLength(types[0]!) === undefined) throw refuse(`a ${types[0]!} public key`)
  const type = decodedType(issuer.spki, types)
  return type !== undefined && suited.includes(type)
}
