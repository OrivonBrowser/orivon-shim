// `crypto.KeyObject` and `createSecretKey`, `createPublicKey`, `createPrivateKey`: a key held as its material (bytes for a
// secret key, an `AsymmetricKey` for the others), read from and written to PEM, DER and JWK as Node does. The material
// of a key lives in a table here and not on the object, so `export` is the only way to see it. What the other `crypto`
// members need from a key is the small API at the end of this file (`isKeyObject`, `secretKeyBytes`, `asymmetricKeyOf`,
// `pemOf`); the encodings themselves are crypto-key-encoding.ts and crypto-key-encryption.ts.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { bytesOf as textOrBytes } from './crypto-bytes.js'
import { receivedText } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { type AsymmetricKey, UnrecognisedKeyError, UnsupportedKeyError, decodeAsymmetricDer, decodeJwk, encodeJwk, encodePkcs8, encodeRsaPrivate, encodeRsaPublic, encodeSec1, encodeSpki, hasPrivatePart, keyDetails, publicPart, samePublicKey } from './crypto-key-encoding.js'
import { BadDecryptError, UnknownCipherError, decryptPem, decryptPkcs8, encryptPem, encryptPkcs8 } from './crypto-key-encryption.js'
import { PqKeyError } from './crypto-pq-encoding.js'
import { readPemBlocks, toBase64Url, writePem } from './crypto-asn1.js'
import { markKeyObject, registerKeyReviver, registerKeyReader } from './key-object-check.js'

type Material = { type: 'secret', bytes: Uint8Array } | { type: 'public' | 'private', key: AsymmetricKey }

/** What `new KeyObject(type, handle)` takes as its handle: only a key made here has one. */
class KeyObjectHandle { constructor (readonly material: Material) {} }

const MATERIAL = new WeakMap<object, Material>()

const kKeyType = Symbol('kKeyType')
const kAsymmetricKeyType = Symbol('kAsymmetricKeyType')
const kAsymmetricKeyDetails = Symbol('kAsymmetricKeyDetails')
type Tagged = Record<symbol, unknown>

// ---------------------------------------------------------------------------------------------------- errors

/** Node's inspected form of an argument in an ERR_INVALID_ARG_VALUE message: strings single-quoted, the rest as they print. */
const shown = (value: unknown): string => typeof value === 'string' ? `'${value}'` : typeof value === 'symbol' ? value.toString() : String(value)

export function invalidValue (name: string, value: unknown, reason = 'is invalid'): TypeError & { code: string } {
  const kind = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${kind} '${name}' ${reason}. Received ${shown(value)}`)
}

const oneOf = (name: string, allowed: string, value: unknown): TypeError & { code: string } => invalidValue(name, value, `must be one of: ${allowed}`)

/** `Received ...` as Node words it: a string longer than 28 characters is cut to 25 and ends in `...`. */
function received (value: unknown): string {
  if (typeof value !== 'string') return receivedText(value)
  const text = value.length > 28 ? `${value.slice(0, 25)}...` : value
  return `Received type string (${text.includes("'") && !text.includes('"') ? `"${text}"` : `'${text}'`})`
}

export function wrongType (name: string, expected: string, value: unknown, noun: 'argument' | 'property' = name.includes('.') ? 'property' : 'argument'): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${noun} must be ${expected}. ${received(value)}`)
}

export const wrongKeyObjectType = (actual: string, expected: string): TypeError & { code: string } =>
  codedError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${actual}, expected ${expected}.`)

const incompatible = (text: string): Error & { code: string } => codedError(Error, 'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS', text)

/** An OpenSSL error as Node surfaces one: `error:<code>:<library>::<reason>` with the parts it was built from. */
function openssl (code: string, hex: string, library: string, reason: string, stack: string[] = []): Error & { code: string } {
  const message = `error:${hex}:${library}::${reason}`
  return Object.assign(codedError(Error, code, message), { library, reason, opensslErrorStack: stack.length === 0 ? [message] : stack })
}

const unsupportedDecoder = (): Error => openssl('ERR_OSSL_UNSUPPORTED', '1E08010C', 'DECODER routines', 'unsupported')
const badDecrypt = (): Error => openssl('ERR_OSSL_BAD_DECRYPT', '1C800064', 'Provider routines', 'bad decrypt')
/** An ML key whose two forms disagree, or a private key that is none. */
const invalidKey = (): Error => openssl('ERR_OSSL_INVALID_KEY', '1C80009E', 'Provider routines', 'invalid key')
const noPassphrase = (): Error => openssl('ERR_OSSL_CRYPTO_INTERRUPTED_OR_CANCELLED', '07880109', 'common libcrypto routines', 'interrupted or cancelled')

const WRONG_TAG = ['error:0688010A:asn1 encoding routines::nested asn1 error', 'error:0688010A:asn1 encoding routines::nested asn1 error', 'error:068000A8:asn1 encoding routines::wrong tag']
/** What Node throws for DER bytes that are not the key their declared type says. */
const failedToRead = (stack: string[]): Error => Object.assign(new Error('Failed to read asymmetric key'), { opensslErrorStack: stack })

const refuse = (api: string, what: string): Error => refuseShim(api, 'unimplemented', `${api}: ${what}, which this build does not have. See README.md of src/shim/polyfills/ for the key types and encodings it reads and writes.`)

// ---------------------------------------------------------------------------------------------------- argument kinds

const isArrayBuffer = (value: unknown): value is ArrayBuffer => value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)
export const isBinary = (value: unknown): value is ArrayBuffer | ArrayBufferView => isArrayBuffer(value) || ArrayBuffer.isView(value)
export const isCryptoKey = (value: unknown): boolean => typeof CryptoKey !== 'undefined' && value instanceof CryptoKey

export function bytesOf (value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return isArrayBuffer(value) ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
}

/** A copy of the bytes: a key made from a buffer does not change when the buffer does. */
const copyOf = (value: ArrayBuffer | ArrayBufferView): Uint8Array => bytesOf(value).slice()

/** A string's bytes in the encoding given with it, as Node reads a key, a passphrase or a secret. */
const textBytes = (text: string, encoding: unknown): Uint8Array => new Uint8Array(textOrBytes(text, 'key', encoding))

// ---------------------------------------------------------------------------------------------------- the classes

function materialOf (key: unknown): Material {
  const material = typeof key === 'object' && key !== null ? MATERIAL.get(key) : undefined
  if (material === undefined) throw new TypeError('Illegal invocation')
  return material
}

function asymmetricOf (key: unknown): AsymmetricKey {
  const material = materialOf(key)
  if (material.type === 'secret') throw new TypeError('Illegal invocation')
  return material.key
}

/** What `KeyObject.from` and `toCryptoKey` need of `subtle`, which [`webcrypto/`](webcrypto/) files as it loads. */
export interface CryptoKeyBridge {
  readonly keyObjectFrom: (key: CryptoKey) => KeyObject
  readonly cryptoKeyFrom: (key: KeyObject, algorithm: unknown, extractable: unknown, keyUsages: unknown) => CryptoKey
}

let bridge: CryptoKeyBridge | undefined

export function registerCryptoKeyBridge (given: CryptoKeyBridge): void {
  bridge = given
  registerKeyReader(given.keyObjectFrom)
}

export class KeyObject {
  constructor (type: unknown, handle: unknown) {
    if (type !== 'secret' && type !== 'public' && type !== 'private') throw invalidValue('type', type)
    if (typeof handle !== 'object' || !(handle instanceof KeyObjectHandle)) throw wrongType('handle', 'of type object', handle)
    MATERIAL.set(this, handle.material)
    ;(this as unknown as Tagged)[kKeyType] = type
  }

  static from (key: unknown): KeyObject {
    if (!isCryptoKey(key)) throw wrongType('key', 'an instance of CryptoKey', key)
    return (bridge as CryptoKeyBridge).keyObjectFrom(key as CryptoKey)
  }

  get type (): 'secret' | 'public' | 'private' { return materialOf(this).type }

  get [Symbol.toStringTag] (): string { return 'KeyObject' }

  equals (otherKeyObject: unknown): boolean {
    if (!isKeyObject(otherKeyObject)) throw wrongType('otherKeyObject', 'an instance of KeyObject', otherKeyObject)
    const mine = materialOf(this)
    const theirs = materialOf(otherKeyObject)
    if (mine.type !== theirs.type) return false
    if (mine.type === 'secret' && theirs.type === 'secret') return mine.bytes.length === theirs.bytes.length && mine.bytes.every((byte, at) => byte === theirs.bytes[at])
    return mine.type !== 'secret' && theirs.type !== 'secret' && samePublicKey(mine.key, theirs.key)
  }
}

class SecretKeyObject extends KeyObject {
  constructor (handle: KeyObjectHandle) { super('secret', handle) }

  get symmetricKeySize (): number { return (materialOf(this) as { bytes: Uint8Array }).bytes.length }

  export (options?: unknown): Buffer | Record<string, string> {
    const format = options === undefined ? undefined : exportOptions(options, ['buffer', 'jwk']).format
    const bytes = (materialOf(this) as { bytes: Uint8Array }).bytes
    return format === 'jwk' ? { kty: 'oct', k: toBase64Url(bytes) } : Buffer.from(bytes)
  }

  toCryptoKey (algorithm: unknown, extractable: unknown, keyUsages: unknown): CryptoKey {
    return (bridge as CryptoKeyBridge).cryptoKeyFrom(this, algorithm, extractable, keyUsages)
  }
}

class AsymmetricKeyObject extends KeyObject {
  get asymmetricKeyType (): string {
    const tagged = this as unknown as Tagged
    return (tagged[kAsymmetricKeyType] ??= asymmetricOf(this).kind) as string
  }

  get asymmetricKeyDetails (): Record<string, unknown> {
    const tagged = this as unknown as Tagged
    return (tagged[kAsymmetricKeyDetails] ??= keyDetails(asymmetricOf(this))) as Record<string, unknown>
  }

  toCryptoKey (algorithm: unknown, extractable: unknown, keyUsages: unknown): CryptoKey {
    return (bridge as CryptoKeyBridge).cryptoKeyFrom(this, algorithm, extractable, keyUsages)
  }
}

class PublicKeyObject extends AsymmetricKeyObject {
  constructor (handle: KeyObjectHandle) { super('public', handle) }

  export (options?: unknown): string | Buffer | Record<string, string> { return exportAsymmetric(this, 'public', options) }
}

class PrivateKeyObject extends AsymmetricKeyObject {
  constructor (handle: KeyObjectHandle) { super('private', handle) }

  export (options?: unknown): string | Buffer | Record<string, string> { return exportAsymmetric(this, 'private', options) }
}

function makeKeyObject (material: Material): KeyObject {
  const handle = new KeyObjectHandle(material)
  const Made = material.type === 'secret' ? SecretKeyObject : material.type === 'public' ? PublicKeyObject : PrivateKeyObject
  const object = new Made(handle)
  markKeyObject(object)
  return object
}

export const isKeyObject = (value: unknown): value is KeyObject => typeof value === 'object' && value !== null && MATERIAL.has(value)

// ---------------------------------------------------------------------------------------------------- export

type Options = Record<string, unknown>

/** `options` as an object, and its `format` one of `allowed` (undefined is allowed for a secret key's, which has a default). */
function exportOptions (options: unknown, allowed: string[]): Options & { format: unknown } {
  if (typeof options !== 'object' || options === null) throw wrongType('options', 'of type object', options)
  const { format } = options as Options
  if (format !== undefined && !allowed.includes(format as string)) throw oneOf('options.format', ['undefined', ...allowed.map((name) => `'${name}'`)].join(', '), format)
  return options as Options & { format: unknown }
}

function passphraseBytes (value: unknown, encoding: unknown): Uint8Array {
  if (typeof value === 'string') return textBytes(value, encoding)
  if (isBinary(value)) return copyOf(value)
  throw invalidValue('options.passphrase', value)
}

function exportAsymmetric (object: KeyObject, kind: 'public' | 'private', options: unknown): string | Buffer | Record<string, string> {
  if (typeof options !== 'object' || options === null) throw wrongType('options', 'of type object', options)
  const { format, type, cipher, passphrase, encoding } = options as Options
  const key = asymmetricOf(object)
  if (format !== 'pem' && format !== 'der' && format !== 'jwk') throw invalidValue('options.format', format)
  if (format === 'jwk') {
    if (kind === 'private' && passphrase !== undefined) throw incompatible('The selected key encoding jwk does not support encryption.')
    const jwk = encodeJwk(kind === 'public' ? publicPart(key) : key)
    if (jwk === undefined) throw codedError(Error, 'ERR_CRYPTO_JWK_UNSUPPORTED_KEY_TYPE', 'Unsupported JWK Key Type.')
    return jwk
  }
  const types = kind === 'public' ? ['pkcs1', 'spki'] : ['pkcs1', 'pkcs8', 'sec1']
  if (typeof type !== 'string' || !types.includes(type)) throw invalidValue('options.type', type)
  if (type === 'pkcs1' && key.kind !== 'rsa') throw incompatible('The selected key encoding pkcs1 can only be used for RSA keys.')
  if (type === 'sec1' && key.kind !== 'ec') throw incompatible('The selected key encoding sec1 can only be used for EC keys.')
  let secret: Uint8Array | undefined
  // A null cipher is none, as Node takes it; a passphrase still needs one.
  if (kind === 'private' && (cipher != null || passphrase !== undefined)) {
    if (typeof cipher !== 'string') throw invalidValue('options.cipher', cipher)
    if (passphrase === undefined) throw invalidValue('options.passphrase', passphrase)
    secret = passphraseBytes(passphrase, encoding)
    if (type !== 'pkcs8' && format === 'der') throw incompatible(`The selected key encoding ${type} does not support encryption.`)
  }
  const result = kind === 'public' ? exportPublic(key, type, format) : exportPrivate(key, type, format, cipher as string | undefined, secret)
  return typeof result === 'string' ? result : Buffer.from(result)
}

function exportPublic (key: AsymmetricKey, type: string, format: string): string | Uint8Array {
  const der = type === 'pkcs1' ? encodeRsaPublic(key as Extract<AsymmetricKey, { n: bigint }>) : encodeSpki(key)
  return format === 'pem' ? writePem(type === 'pkcs1' ? 'RSA PUBLIC KEY' : 'PUBLIC KEY', der) : der
}

function exportPrivate (key: AsymmetricKey, type: string, format: string, cipher: string | undefined, passphrase: Uint8Array | undefined): string | Uint8Array {
  const der = type === 'pkcs1' ? encodeRsaPrivate(key as Extract<AsymmetricKey, { n: bigint }>) : type === 'sec1' ? encodeSec1(key as Extract<AsymmetricKey, { kind: 'ec' }>) : encodePkcs8(key)
  try {
    if (passphrase !== undefined && type === 'pkcs8') {
      const encrypted = encryptPkcs8(der, cipher!, passphrase)
      return format === 'pem' ? writePem('ENCRYPTED PRIVATE KEY', encrypted) : encrypted
    }
    if (passphrase !== undefined) return encryptPem(type === 'pkcs1' ? 'RSA PRIVATE KEY' : 'EC PRIVATE KEY', der, cipher!, passphrase)
  } catch (error) {
    if (error instanceof UnknownCipherError) throw codedError(Error, 'ERR_CRYPTO_UNKNOWN_CIPHER', 'Unknown cipher')
    if (error instanceof UnsupportedKeyError) throw refuse('crypto.KeyObject#export', error.message)
    throw error
  }
  return format === 'pem' ? writePem(type === 'pkcs1' ? 'RSA PRIVATE KEY' : type === 'sec1' ? 'EC PRIVATE KEY' : 'PRIVATE KEY', der) : der
}

// ---------------------------------------------------------------------------------------------------- import

interface KeyInput { data: unknown, format: 'pem' | 'der' | 'jwk', type: unknown, passphrase: Uint8Array | undefined }

const KEY_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView'
const INPUT_TYPES_PUBLIC = ['pkcs1', 'pkcs8', 'spki', 'sec1']
const INPUT_TYPES_PRIVATE = ['pkcs1', 'pkcs8', 'sec1']
const PUBLIC_KEY_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey'

/** The key argument of createPublicKey and createPrivateKey, taken apart. A `KeyObject` or `CryptoKey` comes back as `data`. */
function readInput (key: unknown, forPublic: boolean): KeyInput {
  const expected = forPublic ? PUBLIC_KEY_TYPES : KEY_TYPES
  if (typeof key === 'string' || isBinary(key)) return { data: key, format: 'pem', type: undefined, passphrase: undefined }
  if (isKeyObject(key) || isCryptoKey(key)) {
    if (!forPublic) throw wrongType('key', expected, key)
    return { data: key, format: 'pem', type: undefined, passphrase: undefined }
  }
  if (typeof key !== 'object') throw wrongType('key', expected, key)
  // Destructured from `key`, so that a null argument fails with the engine's own message, as Node's does.
  const { key: data, encoding, format = 'pem', type, passphrase } = key as Options
  if (format !== 'pem' && format !== 'der' && format !== 'jwk') throw invalidValue('options.format', format)
  if (format === 'jwk') {
    if (typeof data !== 'object' || data === null) throw wrongType('key.key', 'of type object', data)
  } else if (typeof data !== 'string' && !isBinary(data) && !(forPublic && (isKeyObject(data) || isCryptoKey(data)))) {
    throw wrongType('key.key', expected, data)
  }
  // Node's own order and wording: the type, which a PEM that names one is held to as a DER is, then the passphrase.
  if (format !== 'jwk' && (type !== undefined || format === 'der') && !(forPublic ? INPUT_TYPES_PUBLIC : INPUT_TYPES_PRIVATE).includes(type as string)) throw invalidValue('options.type', type)
  let secret: Uint8Array | undefined
  if (passphrase !== undefined) {
    if (typeof passphrase !== 'string' && !isBinary(passphrase)) throw invalidValue('options.passphrase', passphrase)
    secret = passphraseBytes(passphrase, encoding)
  }
  // The key itself, when it is text, is in that encoding too.
  return { data: format !== 'jwk' && typeof data === 'string' ? textBytes(data, encoding) : data, format, type, passphrase: secret }
}

/** The DER of the key a PEM text holds, or what to do about it: the first block that is a key or a certificate. */
function readPem (data: string | ArrayBuffer | ArrayBufferView, passphrase: Uint8Array | undefined): Uint8Array {
  const text = typeof data === 'string' ? data : Buffer.from(bytesOf(data)).toString('latin1')
  const block = readPemBlocks(text).find((candidate) => /(PRIVATE KEY|PUBLIC KEY|CERTIFICATE)$/.test(candidate.label))
  if (block === undefined) throw unsupportedDecoder()
  const protectedBy = block.headers['Proc-Type']?.includes('ENCRYPTED') === true ? block.headers['DEK-Info'] : undefined
  if (protectedBy === undefined) return block.body
  if (passphrase === undefined) throw noPassphrase()
  return decryptPem(protectedBy, block.body, passphrase)
}

function decodeBytes (der: Uint8Array, passphrase: Uint8Array | undefined, mustAsk: 'throw' | 'openssl', spki = false): AsymmetricKey {
  const decoded = decodeAsymmetricDer(der)
  if ('key' in decoded) {
    if (spki && decoded.form !== 'spki') throw new UnrecognisedKeyError('der type')
    return decoded.key
  }
  if (passphrase === undefined) throw mustAsk === 'throw' ? codedError(TypeError, 'ERR_MISSING_PASSPHRASE', 'Passphrase required for encrypted key') : noPassphrase()
  const inner = decodeAsymmetricDer(decryptPkcs8(decoded.encrypted, passphrase))
  if (!('key' in inner)) throw new BadDecryptError('bad decrypt')
  return inner.key
}

const JWK_FAILURES = {
  missing: (name: string, value: unknown): Error => wrongType(`key.${name}`, 'of type string', value),
  invalid: (text: string): Error => codedError(TypeError, 'ERR_CRYPTO_INVALID_JWK', text),
  unsupportedValue: (name: string, value: unknown): Error => oneOf(
    `key.${name}`, name === 'kty' ? "'RSA', 'EC', 'OKP', 'AKP'" : name === 'alg' ? "'ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'" : "'P-256', 'secp256k1', 'P-384', 'P-521'", value
  )
}

/** The key the bytes, PEM or JWK of `input` hold, as the decoders raise their failures: `readKey` turns those into Node's. */
function decodeInput (input: KeyInput, forPublic: boolean): AsymmetricKey {
  const { data, format, type, passphrase } = input
  if (format === 'jwk') {
    const jwk = data as Options
    return decodeJwk(jwk, !forPublic, JWK_FAILURES)
  }
  if (format === 'pem') return decodeBytes(readPem(data as string | ArrayBuffer | ArrayBufferView, passphrase), passphrase, 'openssl')
  try {
    // The decoders keep slices of what they read (a seed, a point), so a copy goes in: the key must not follow the caller's buffer.
    return decodeBytes(copyOf(data as ArrayBuffer | ArrayBufferView), passphrase, 'throw', type === 'spki')
  } catch (error) {
    if (error instanceof PqKeyError && error.failure === 'form') throw unsupportedDecoder()
    if (error instanceof UnrecognisedKeyError) throw failedToRead(error.message === 'ec point' ? ['error:03000072:digital envelope routines::decode error'] : WRONG_TAG)
    throw error
  }
}

/** The key a createPublicKey or createPrivateKey argument holds, with its private half when the data has one. */
function readKey (key: unknown, api: string, forPublic: boolean): AsymmetricKey | KeyObject {
  const input = readInput(key, forPublic)
  const { data } = input
  if (isKeyObject(data)) return data
  if (isCryptoKey(data)) {
    if (!forPublic) throw wrongType('key', 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, or object', data)
    return KeyObject.from(data)
  }
  try {
    return decodeInput(input, forPublic)
  } catch (error) {
    if (error instanceof UnsupportedKeyError) throw refuse(api, error.message)
    if (error instanceof BadDecryptError) throw badDecrypt()
    if (error instanceof UnrecognisedKeyError) throw unsupportedDecoder()
    if (error instanceof PqKeyError) throw error.failure === 'invalid' ? invalidKey() : unsupportedDecoder()
    throw error
  }
}

export function createSecretKey (key: unknown, encoding?: unknown): KeyObject {
  if (typeof key === 'string') return makeKeyObject({ type: 'secret', bytes: textBytes(key, encoding) })
  if (!isBinary(key)) throw wrongType('key', 'an instance of ArrayBuffer, Buffer, TypedArray, or DataView', key)
  return makeKeyObject({ type: 'secret', bytes: copyOf(key) })
}

export function createPublicKey (key: unknown): KeyObject {
  const read = readKey(key, 'crypto.createPublicKey', true)
  if (isKeyObject(read)) {
    const material = materialOf(read)
    if (material.type !== 'private') throw wrongKeyObjectType(material.type, 'private')
    return makeKeyObject({ type: 'public', key: publicPart(material.key) })
  }
  return makeKeyObject({ type: 'public', key: publicPart(read) })
}

export function createPrivateKey (key: unknown): KeyObject {
  const read = readKey(key, 'crypto.createPrivateKey', false) as AsymmetricKey
  if (!hasPrivatePart(read)) throw unsupportedDecoder()
  return makeKeyObject({ type: 'private', key: read })
}

// ---------------------------------------------------------------------------------------------------- for the other members of crypto

/** The bytes of a secret key. Another type of key is the wrong one for a cipher or an HMAC. */
export function secretKeyBytes (key: KeyObject): Uint8Array {
  const material = materialOf(key)
  if (material.type !== 'secret') throw wrongKeyObjectType(material.type, 'secret')
  return material.bytes
}

/** The material of a public or private key, as the encodings take it. */
export function asymmetricKeyOf (key: KeyObject): { type: 'public' | 'private', key: AsymmetricKey } {
  const material = materialOf(key)
  if (material.type === 'secret') throw wrongKeyObjectType('secret', 'private')
  return material
}

/**
 * The type of the key a key argument holds (`'ed25519'`, `'x448'`, `'rsa'`), for the members that fail on a type before they
 * read the key any further: a key of a type this build refuses to read still says which type it is. `undefined` where the
 * argument holds no key this build can name, which the member that runs the operation then reports as it always has.
 */
export function keyKindOf (key: unknown): string | undefined {
  try {
    const input = readInput(key, true)
    if (isKeyObject(input.data)) return asymmetricKeyOf(input.data).key.kind
    if (isCryptoKey(input.data)) return undefined
    return decodeInput(input, true).kind
  } catch (error) {
    return error instanceof UnsupportedKeyError ? error.algorithm : undefined
  }
}

/**
 * The PEM `crypto-browserify`'s own sign, verify and RSA functions read for `key`: a private key as PKCS#8 and a public
 * key as SPKI. `need` says which half the caller uses: a public key cannot stand where a private one is needed, and a
 * private key gives its public half where a public one is.
 */
export function pemOf (key: KeyObject, need: 'public' | 'private'): string {
  const material = materialOf(key)
  if (material.type === 'secret') throw wrongKeyObjectType('secret', need === 'private' ? 'private' : 'private or public')
  if (need === 'private') {
    if (material.type !== 'private') throw wrongKeyObjectType(material.type, 'private')
    return writePem('PRIVATE KEY', encodePkcs8(material.key))
  }
  return writePem('PUBLIC KEY', encodeSpki(publicPart(material.key)))
}

// ---------------------------------------------------------------------------------------------------- for key generation

/** A secret `KeyObject` over `bytes`, which the caller made and hands over. */
export const secretKeyObject = (bytes: Uint8Array): KeyObject => makeKeyObject({ type: 'secret', bytes })

/** A public or private `KeyObject` over a key the caller made. */
export const asymmetricKeyObject = (type: 'public' | 'private', key: AsymmetricKey): KeyObject => makeKeyObject({ type, key })

registerKeyReviver((type, bytes) => {
  if (type === 'secret') return createSecretKey(bytes)
  const input = { key: bytes, format: 'der', type: type === 'public' ? 'spki' : 'pkcs8' }
  return type === 'public' ? createPublicKey(input) : createPrivateKey(input)
})
