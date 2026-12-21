// `crypto.X509Certificate`: Node's class (lib/internal/crypto/x509.js: its argument checks, its cached getters, its
// `inspect` form) over a certificate read in this package from PEM or DER (crypto-x509-parse.ts), with the text forms
// OpenSSL gives a name (crypto-x509-name.ts), the alternative names and access descriptions (crypto-x509-names.ts), the
// host, email and address checks (crypto-x509-match.ts) and the signature check (crypto-x509-verify.ts). The public key is
// a `KeyObject` of crypto-key-object.ts, so a certificate carries the key types that file reads and refuses the rest.

import { Buffer } from 'buffer'
import { inspect } from 'util'
import { invalidArgType, invalidOption } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { objectIdOf, writePem } from './crypto-asn1.js'
import { type RsaKey, UnrecognisedKeyError, UnsupportedKeyError, decodeAsymmetricDer, encodeSpki, publicPart, samePublicKey } from './crypto-key-encoding.js'
import { type KeyObject, asymmetricKeyOf, createPublicKey, isKeyObject, wrongType } from './crypto-key-object.js'
import { decodePoint, encodePoint } from './crypto-curves.js'
import { digestNamed } from './crypto-sign-digest.js'
import { EXTENSIONS, type Profile, firstExtension, isCertificateAuthority, mayIssue, profileOf } from './crypto-x509-extensions.js'
import { Undecided } from './crypto-x509-genname.js'
import { CHECK_FLAGS, type Check, type Identity, checkEmail, checkHost, checkIp } from './crypto-x509-match.js'
import { nameObject, printName, sameName } from './crypto-x509-name.js'
import { infoAccessText, subjectAltNameText } from './crypto-x509-names.js'
import { longName } from './crypto-x509-oids.js'
import { elementsIn, encodeElement, opensslFailure, readElement } from './crypto-x509-der.js'
import { type Certificate, readCertificate, serialText } from './crypto-x509-parse.js'
import { formatTime, timeDate } from './crypto-x509-time.js'
import { signatureSuitsKey } from './crypto-x509-sigid.js'
import { verifyCertificate } from './crypto-x509-verify.js'

const kInternalState = Symbol('kInternalState')
const kHandle = Symbol('kHandle')
/** Node's `util.inspect.custom`, spelt out because the page's `util` does not carry it. */
const kInspect = Symbol.for('nodejs.util.inspect.custom')

const colonHex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join(':')
const bytesOf = (view: ArrayBufferView): Uint8Array => new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
const hex = (value: bigint): string => value.toString(16).toUpperCase()

/** An RSA key's SubjectPublicKeyInfo as Node's `pubkey` writes it: an RSASSA-PSS key goes out under the plain `rsaEncryption` identifier with no parameters. */
function rsaPublicKeyInfo (key: RsaKey): Uint8Array {
  const info = encodeSpki({ kind: 'rsa', n: key.n, e: key.e })
  if (key.kind === 'rsa') return info
  const [algorithm, bits] = elementsIn(readElement(info).element.content)
  return encodeElement(0x30, Buffer.concat([encodeElement(0x30, elementsIn(algorithm!.content)[0]!.der), bits!.der]))
}

/** The exponent as Node prints it: `0x` and lower case digits of the low 64 bits as OpenSSL's `BN_get_word` gives them (all ones for a larger value). */
function exponentText (exponent: bigint): string {
  const word = exponent > 0xffff_ffff_ffff_ffffn ? 0xffff_ffff_ffff_ffffn : exponent
  const high = word >> 32n
  const low = word & 0xffff_ffffn
  return high === 0n ? `0x${low.toString(16)}` : `0x${high.toString(16)}${low.toString(16).padStart(8, '0')}`
}

/** What the native handle of Node's class does: every question one certificate answers. */
class Handle {
  private readonly profile: Profile
  private keyObject: KeyObject | undefined

  constructor (readonly certificate: Certificate) { this.profile = profileOf(certificate) }

  private oneName (name: Certificate['subject']): string | undefined {
    const text = printName(name, 'multiline')
    return text === '' ? undefined : text
  }

  subject (): string | undefined { return this.oneName(this.certificate.subject) }
  issuer (): string | undefined { return this.oneName(this.certificate.issuer) }

  /** What a question that needs a form of general name this build cannot judge answers: a refusal by name, never a guess. */
  private undecided (api: string, reason: string): Error {
    return refuseShim(`crypto.X509Certificate#${api}`, 'unimplemented', `crypto.X509Certificate#${api}: the certificate holds ${reason}, which OpenSSL reads and this build cannot judge, so it does not guess an answer.`)
  }

  /** The answer of `make`, or the refusal where it met a general name this build cannot judge. */
  private deciding<T> (api: string, make: () => T): T {
    try { return make() } catch (error) {
      if (error instanceof Undecided) throw this.undecided(api, error.message)
      throw error
    }
  }

  subjectAltName (): string | undefined {
    const extension = firstExtension(this.certificate.extensions, EXTENSIONS.subjectAltName)
    return extension === undefined ? undefined : this.deciding('subjectAltName', () => subjectAltNameText(extension.value))
  }

  infoAccess (): string | undefined {
    const extension = firstExtension(this.certificate.extensions, EXTENSIONS.authorityInfoAccess)
    return extension === undefined ? undefined : this.deciding('infoAccess', () => infoAccessText(extension.value))
  }

  validFrom (): string { return formatTime(this.certificate.notBefore) }
  validTo (): string { return formatTime(this.certificate.notAfter) }
  validFromDate (): Date { return timeDate(this.certificate.notBefore) }
  validToDate (): Date { return timeDate(this.certificate.notAfter) }
  fingerprint (): string { return colonHex(digestNamed('sha1').hash(this.certificate.der)) }
  fingerprint256 (): string { return colonHex(digestNamed('sha256').hash(this.certificate.der)) }
  fingerprint512 (): string { return colonHex(digestNamed('sha512').hash(this.certificate.der)) }
  keyUsage (): string[] | undefined { return this.profile.extendedKeyUsage.state === 'ok' ? this.profile.extendedKeyUsage.value : undefined }
  serialNumber (): string { return serialText(this.certificate.serial) }
  private algorithmOid (): string {
    const [id] = elementsIn(this.certificate.outerAlgorithm.content)
    return objectIdOf({ tag: id!.tag, content: id!.content })
  }
  signatureAlgorithm (): string { return longName(this.algorithmOid()) }
  signatureAlgorithmOid (): string { return this.algorithmOid() }
  raw (): Buffer { return Buffer.from(this.certificate.der) }
  pem (): string { return writePem('CERTIFICATE', this.certificate.der) }
  checkCA (): boolean {
    if (this.profile.undecided !== undefined) throw this.undecided('ca', this.profile.undecided)
    return isCertificateAuthority(this.profile)
  }

  publicKey (): KeyObject {
    this.keyObject ??= createPublicKey({ key: Buffer.from(this.certificate.spki.der), format: 'der', type: 'spki' })
    return this.keyObject
  }

  private identity (api: string): Identity {
    const { alternativeNames } = this.profile
    if (alternativeNames.state === 'undecided') throw this.undecided(api, alternativeNames.reason)
    return { alternativeNames: alternativeNames.state === 'ok' ? alternativeNames.value : undefined, subject: this.certificate.subject }
  }

  checkHost (name: string, flags: number): Check { return checkHost(this.identity('checkHost'), Buffer.from(name, 'utf8'), flags) }
  checkEmail (email: string, flags: number): Check { return checkEmail(this.identity('checkEmail'), Buffer.from(email, 'utf8'), flags) }
  checkIP (ip: string, flags: number): Check { return checkIp(this.identity('checkIP'), ip, flags) }

  /**
   * `X509_check_issued(other, this) == X509_V_OK`: the names, the authority key identifier, the signing permission and
   * the type of the issuer's key agree. The key is judged last: it is where a key this build cannot read is refused.
   */
  checkIssued (issuer: Handle): boolean {
    const undecided = this.profile.undecided ?? issuer.profile.undecided
    if (undecided !== undefined) throw this.undecided('checkIssued', undecided)
    if (this.profile.invalid || issuer.profile.invalid) return false
    if (!sameName(issuer.certificate.subject, this.certificate.issuer)) return false
    if (!this.nameIdentifiersAgree(issuer)) return false
    if (!mayIssue(issuer.profile, this.profile)) return false
    return signatureSuitsKey(this.certificate, issuer.certificate)
  }

  /** `X509_check_akid`: what the authority key identifier names agrees with the issuer. */
  private nameIdentifiersAgree (issuer: Handle): boolean {
    const { authorityKeyIdentifier: akid } = this.profile
    if (akid.state !== 'ok') return true
    const { keyId, serial, issuer: names } = akid.value
    const { subjectKeyIdentifier: skid } = issuer.profile
    if (keyId !== undefined && skid.state === 'ok' && !sameBytes(keyId, skid.value)) return false
    if (serial !== undefined && serialText(serial) !== serialText(issuer.certificate.serial)) return false
    const directory = names?.find((name) => name.kind === 'dir')
    return directory === undefined || directory.kind !== 'dir' || sameName(directory.name, issuer.certificate.issuer)
  }

  checkPrivateKey (key: KeyObject): boolean {
    return samePublicKey(asymmetricKeyOf(this.publicKey()).key, publicPart(asymmetricKeyOf(key).key))
  }

  verify (key: KeyObject): boolean { return verifyCertificate(this.certificate, asymmetricKeyOf(key).key) }

  /** The object `tls` hands out for a peer certificate, built here from the same facts. */
  toLegacy (): Record<string, unknown> {
    const key = this.legacyKey()
    const rsa = key?.kind === 'rsa' || key?.kind === 'rsa-pss' ? key : undefined
    const ec = key?.kind === 'ec' ? key : undefined
    const point = ec === undefined ? undefined : decodePoint(ec.curve, ec.point)
    return {
      subject: nameObject(this.certificate.subject),
      issuer: nameObject(this.certificate.issuer),
      subjectaltname: this.subjectAltName(),
      infoAccess: this.infoAccess(),
      ca: this.checkCA(),
      modulus: rsa === undefined ? undefined : hex(rsa.n),
      exponent: rsa === undefined ? undefined : exponentText(rsa.e),
      pubkey: rsa !== undefined ? Buffer.from(rsaPublicKeyInfo(rsa)) : ec !== undefined && point !== undefined ? Buffer.from(encodePoint(ec.curve, point.x, point.y, 'uncompressed')) : undefined,
      bits: rsa !== undefined ? rsa.n.toString(2).length : ec?.curve.n.toString(2).length,
      valid_from: this.validFrom(),
      valid_to: this.validTo(),
      fingerprint: this.fingerprint(),
      fingerprint256: this.fingerprint256(),
      fingerprint512: this.fingerprint512(),
      ext_key_usage: this.keyUsage(),
      serialNumber: this.serialNumber(),
      raw: this.raw(),
      asn1Curve: ec?.curve.name,
      nistCurve: ec?.curve.jwk.startsWith('P-') === true ? ec.curve.jwk : undefined
    }
  }

  /** The certificate's key where this build holds its type; a key of a type it cannot read shows none of the fields that come from it. */
  private legacyKey (): ReturnType<typeof asymmetricKeyOf>['key'] | undefined {
    try {
      const decoded = decodeAsymmetricDer(this.certificate.spki.der)
      return 'key' in decoded ? decoded.key : undefined
    } catch (error) {
      if (error instanceof UnrecognisedKeyError) return undefined
      if (error instanceof UnsupportedKeyError && /keys$/.test(error.message)) return undefined
      if (error instanceof UnsupportedKeyError) throw refuseShim('crypto.X509Certificate#toLegacyObject', 'unimplemented', `crypto.X509Certificate#toLegacyObject: a public key with ${error.message}, which this build does not read.`)
      throw error
    }
  }
}

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])

/** Node's `getFlags` of lib/internal/crypto/x509.js: the options of `checkHost` and its kin as OpenSSL's flag bits. */
function getFlags (options: unknown = {}): number {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
  const { subject = 'default', wildcards = true, partialWildcards = true, multiLabelWildcards = false, singleLabelSubdomains = false } = { ...options } as Record<string, unknown>
  if (typeof subject !== 'string') throw invalidOption('subject', 'of type string', subject)
  if (typeof wildcards !== 'boolean') throw invalidOption('wildcards', 'of type boolean', wildcards)
  if (typeof partialWildcards !== 'boolean') throw invalidOption('partialWildcards', 'of type boolean', partialWildcards)
  if (typeof multiLabelWildcards !== 'boolean') throw invalidOption('multiLabelWildcards', 'of type boolean', multiLabelWildcards)
  if (typeof singleLabelSubdomains !== 'boolean') throw invalidOption('singleLabelSubdomains', 'of type boolean', singleLabelSubdomains)
  let flags = 0
  if (subject === 'always') flags |= CHECK_FLAGS.alwaysCheckSubject
  else if (subject === 'never') flags |= CHECK_FLAGS.neverCheckSubject
  else if (subject !== 'default') throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.subject' is invalid. Received '${subject}'`)
  if (!wildcards) flags |= CHECK_FLAGS.noWildcards
  if (!partialWildcards) flags |= CHECK_FLAGS.noPartialWildcards
  if (multiLabelWildcards) flags |= CHECK_FLAGS.multiLabelWildcards
  if (singleLabelSubdomains) flags |= CHECK_FLAGS.singleLabelSubdomains
  return flags
}

/** The `infoAccess` of a legacy object: Node's `translatePeerCertificate` turns the text into lists by method. */
function translateInfoAccess (text: string | undefined): Record<string, string[]> | undefined {
  if (text === undefined) return undefined
  const out: Record<string, string[]> = Object.create(null) as Record<string, string[]>
  text.replace(/([^\n:]*):([^\n]*)(?:\n|$)/g, (_all, key: string, value: string) => {
    const entry = value.charCodeAt(0) === 0x22 ? JSON.parse(value) as string : value
    if (key in out) out[key]!.push(entry)
    else out[key] = [entry]
    return ''
  })
  return out
}

/** What a check answers a call with: the matched name, `undefined` for none, or the error for a name that is no name. */
const checkedName = (result: Check, invalid: string, answer: (found: Uint8Array) => string): string | undefined => {
  if (result === 'invalid') throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', invalid)
  if (result === 'failed') throw codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Operation failed')
  return result === 'none' ? undefined : answer(result.found)
}

type State = Map<string, unknown>

function cached<T> (certificate: X509Certificate, name: string, make: () => T): T {
  const state = (certificate as unknown as Record<symbol, State>)[kInternalState]!
  let value = state.get(name) as T | undefined
  if (value === undefined) {
    value = make()
    state.set(name, value)
  }
  return value
}

const handleOf = (certificate: X509Certificate): Handle => (certificate as unknown as Record<symbol, Handle>)[kHandle]!

export class X509Certificate {
  [kInternalState] = new Map<string, unknown>();
  [kHandle]: Handle

  constructor (buffer: unknown) {
    if (typeof buffer === 'string') buffer = Buffer.from(buffer)
    if (!ArrayBuffer.isView(buffer)) throw invalidArgType('buffer', 'of type string or an instance of Buffer, TypedArray, or DataView', buffer)
    // Node hands OpenSSL no memory at all for an empty DataView, and OpenSSL refuses a null one.
    if (buffer instanceof DataView && buffer.byteLength === 0) throw opensslFailure('passed a null parameter')
    this[kHandle] = new Handle(readCertificate(bytesOf(buffer).slice()))
  }

  [kInspect] (depth: number, options: { depth?: number | null }): unknown {
    if (depth < 0) return this
    const opts = { ...options, depth: options.depth == null ? null : options.depth - 1 }
    return `X509Certificate ${inspect({
      subject: this.subject,
      subjectAltName: this.subjectAltName,
      issuer: this.issuer,
      infoAccess: this.infoAccess,
      validFrom: this.validFrom,
      validTo: this.validTo,
      validFromDate: this.validFromDate,
      validToDate: this.validToDate,
      fingerprint: this.fingerprint,
      fingerprint256: this.fingerprint256,
      fingerprint512: this.fingerprint512,
      keyUsage: this.keyUsage,
      serialNumber: this.serialNumber,
      signatureAlgorithm: this.signatureAlgorithm,
      signatureAlgorithmOid: this.signatureAlgorithmOid
    }, opts)}`
  }

  get subject (): string | undefined { return cached(this, 'subject', () => handleOf(this).subject()) }
  get subjectAltName (): string | undefined { return cached(this, 'subjectAltName', () => handleOf(this).subjectAltName()) }
  get issuer (): string | undefined { return cached(this, 'issuer', () => handleOf(this).issuer()) }
  get issuerCertificate (): X509Certificate | undefined { return undefined }
  get infoAccess (): string | undefined { return cached(this, 'infoAccess', () => handleOf(this).infoAccess()) }
  get validFrom (): string { return cached(this, 'validFrom', () => handleOf(this).validFrom()) }
  get validTo (): string { return cached(this, 'validTo', () => handleOf(this).validTo()) }
  get validFromDate (): Date { return cached(this, 'validFromDate', () => handleOf(this).validFromDate()) }
  get validToDate (): Date { return cached(this, 'validToDate', () => handleOf(this).validToDate()) }
  get fingerprint (): string { return cached(this, 'fingerprint', () => handleOf(this).fingerprint()) }
  get fingerprint256 (): string { return cached(this, 'fingerprint256', () => handleOf(this).fingerprint256()) }
  get fingerprint512 (): string { return cached(this, 'fingerprint512', () => handleOf(this).fingerprint512()) }
  get keyUsage (): string[] | undefined { return cached(this, 'keyUsage', () => handleOf(this).keyUsage()) }
  get serialNumber (): string { return cached(this, 'serialNumber', () => handleOf(this).serialNumber()) }
  get signatureAlgorithm (): string { return cached(this, 'signatureAlgorithm', () => handleOf(this).signatureAlgorithm()) }
  get signatureAlgorithmOid (): string { return cached(this, 'signatureAlgorithmOid', () => handleOf(this).signatureAlgorithmOid()) }
  get raw (): Buffer { return cached(this, 'raw', () => handleOf(this).raw()) }
  get publicKey (): KeyObject { return cached(this, 'publicKey', () => handleOf(this).publicKey()) }

  toString (): string { return cached(this, 'pem', () => handleOf(this).pem()) }

  toJSON (): string { return this.toString() }

  get ca (): boolean { return cached(this, 'ca', () => handleOf(this).checkCA()) }

  checkHost (name: unknown, options?: unknown): string | undefined {
    if (typeof name !== 'string') throw invalidArgType('name', 'of type string', name)
    return checkedName(handleOf(this).checkHost(name, getFlags(options)), 'Invalid name', (found) => Buffer.from(found).toString('latin1'))
  }

  checkEmail (email: unknown, options?: unknown): string | undefined {
    if (typeof email !== 'string') throw invalidArgType('email', 'of type string', email)
    return checkedName(handleOf(this).checkEmail(email, getFlags(options)), 'Invalid name', () => email)
  }

  checkIP (ip: unknown, options?: unknown): string | undefined {
    if (typeof ip !== 'string') throw invalidArgType('ip', 'of type string', ip)
    return checkedName(handleOf(this).checkIP(ip, getFlags(options)), 'Invalid IP', () => ip)
  }

  checkIssued (otherCert: unknown): boolean {
    // Node reads the state off the argument whatever it is, so `undefined` and `null` fail on the read.
    if ((otherCert as Record<symbol, unknown>)[kInternalState] === undefined) throw wrongType('otherCert', 'an instance of X509Certificate', otherCert)
    return handleOf(this).checkIssued(handleOf(otherCert as X509Certificate))
  }

  checkPrivateKey (pkey: unknown): boolean {
    if (!isKeyObject(pkey)) throw wrongType('pkey', 'an instance of KeyObject', pkey)
    if (pkey.type !== 'private') throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'pkey' is invalid. Received ${inspect(pkey)}`)
    return handleOf(this).checkPrivateKey(pkey)
  }

  verify (pkey: unknown): boolean {
    if (!isKeyObject(pkey)) throw wrongType('pkey', 'an instance of KeyObject', pkey)
    if (pkey.type !== 'public') throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'pkey' is invalid. Received ${inspect(pkey)}`)
    return handleOf(this).verify(pkey)
  }

  toLegacyObject (): Record<string, unknown> {
    const legacy = handleOf(this).toLegacy()
    legacy.infoAccess = translateInfoAccess(legacy.infoAccess as string | undefined)
    return legacy
  }
}
