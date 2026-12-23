// `crypto.encapsulate(key[, callback])` and `crypto.decapsulate(key, ciphertext[, callback])`: Node 24's key encapsulation,
// as OpenSSL 3.5 runs it. An RSA key uses RSASVE (SP 800-56B): a random value z from 2 to n - 2 is the shared key, and
// z^e mod n the ciphertext, each as long as the modulus. An EC key on P-256, P-384 or P-521 and an X25519 or X448 key use
// the Diffie-Hellman KEM of RFC 9180 (the KEM ids 0x10, 0x11, 0x12, 0x20 and 0x21, with HKDF over SHA-256, SHA-384,
// SHA-512, SHA-256 and SHA-512): the ciphertext is the ephemeral public key, and the shared key is `ExtractAndExpand` over
// the Diffie-Hellman value and the ciphertext and recipient key as sent. An ML-KEM key uses ML-KEM (FIPS 203). Every
// other key OpenSSL has no KEM for (secp256k1, Ed25519, ML-DSA, RSA-PSS) fails the operation as Node does. The arguments
// are checked in Node's order, a failure OpenSSL reports comes out as Node's error thrown at the call or handed to the
// callback (crypto-sign-failure.ts). Not constant-time: README.md's Design notes on T26 say what grade `crypto` is.

import { Buffer } from 'buffer'
import { bigIntToBytes, bytesToBigInt, concatBytes } from './crypto-asn1.js'
import { type Curve, decodePoint, encodePoint, power } from './crypto-curves.js'
import type { AsymmetricKey, EcKey, OkpKey, RsaKey } from './crypto-key-encoding.js'
import { deriveSecret } from '../crypto-engine/keys-pkey.js'
import { agreedSecret, ecPrivate, ecPublic, handleOf, publicBytes } from './crypto-key-handle.js'
import { curve448PublicKey, curve448Seed, decapsulatePq, encapsulatePq, isMlKem, x448Secret } from './crypto-pq-algorithms.js'
import type { PqKey } from './crypto-pq-encoding.js'
import { randomBytes, randomScalar } from './crypto-keygen.js'
import { validateFunction } from './crypto-keygen-args.js'
import { KeyObject, createPrivateKey, createPublicKey, isBinary, isCryptoKey, isKeyObject, bytesOf, wrongType } from './crypto-key-object.js'
import { materialOf } from './crypto-sign-oneshot.js'
import { type Digest, digestNamed } from './crypto-sign-digest.js'
import { operationFailed, runJob } from './crypto-sign-failure.js'
import { privateOperation, publicKeyFault } from './crypto-rsa-signature.js'

const KEY_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey'
const DATA_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView'

type Operation = 'encapsulation' | 'decapsulation'
const failed = (operation: Operation): Error => operationFailed(`Failed to perform ${operation}`)

interface Encapsulated { sharedKey: Uint8Array, ciphertext: Uint8Array }

// ---------------------------------------------------------------------------------------------------- RFC 9180's DHKEM

interface Suite { id: number, digest: Digest, block: number }

const text = (value: string): Uint8Array => new TextEncoder().encode(value)

/** The KEM of each curve OpenSSL has one for: its id, the hash of its HKDF and that hash's block size. */
function suiteOf (curve: Curve): Suite | undefined {
  switch (curve.name) {
    case 'prime256v1': return { id: 0x10, digest: digestNamed('sha256'), block: 64 }
    case 'secp384r1': return { id: 0x11, digest: digestNamed('sha384'), block: 128 }
    case 'secp521r1': return { id: 0x12, digest: digestNamed('sha512'), block: 128 }
    default: return undefined
  }
}
const x25519Suite = (): Suite => ({ id: 0x20, digest: digestNamed('sha256'), block: 64 })
const x448Suite = (): Suite => ({ id: 0x21, digest: digestNamed('sha512'), block: 128 })

/** HMAC (RFC 2104) with a key no longer than the digest's block, which every key here is. */
function hmac (suite: Suite, key: Uint8Array, message: Uint8Array): Uint8Array {
  const padded = new Uint8Array(suite.block)
  padded.set(key)
  const inner = suite.digest.hash(concatBytes(padded.map((byte) => byte ^ 0x36), message))
  return suite.digest.hash(concatBytes(padded.map((byte) => byte ^ 0x5c), inner))
}

/** `ExtractAndExpand(dh, kemContext)`: the shared key, as long as the digest, which is one block of HKDF-Expand. */
function extractAndExpand (suite: Suite, dh: Uint8Array, context: Uint8Array): Uint8Array {
  const size = suite.digest.size
  const labeled = (label: string): Uint8Array => concatBytes(text('HPKE-v1'), text('KEM'), Uint8Array.of(suite.id >> 8, suite.id & 0xff), text(label))
  const prk = hmac(suite, new Uint8Array(size), concatBytes(labeled('eae_prk'), dh))
  const info = concatBytes(Uint8Array.of(size >> 8, size & 0xff), labeled('shared_secret'), context)
  return hmac(suite, prk, concatBytes(info, Uint8Array.of(1)))
}

/** The recipient's public point as OpenSSL puts it in the KEM context: uncompressed, whatever form the key carries. */
function recipientPoint (key: EcKey): { x: bigint, y: bigint, encoded: Uint8Array } {
  const point = decodePoint(key.curve, key.point)!
  return { x: point.x, y: point.y, encoded: encodePoint(key.curve, point.x, point.y, 'uncompressed') }
}

// ---------------------------------------------------------------------------------------------------- the operations

const bitLength = (value: bigint): number => value.toString(2).length

function encapsulateRsa (key: RsaKey): Encapsulated {
  // z runs from 2 to n - 2, which holds no integer for a modulus of 3 or less: OpenSSL fails there, whatever the exponent.
  if (key.kind !== 'rsa' || publicKeyFault(key) !== undefined || key.n < 4n) throw failed('encapsulation')
  const bits = bitLength(key.n)
  const size = Math.ceil(bits / 8)
  for (;;) {
    const bytes = randomBytes(size)
    bytes[0] = bytes[0]! & (0xff >> (size * 8 - bits))
    const z = bytesToBigInt(bytes)
    if (z >= 2n && z <= key.n - 2n) return { sharedKey: bytes, ciphertext: bigIntToBytes(power(z, key.e, key.n), size) }
  }
}

function decapsulateRsa (key: RsaKey, ciphertext: Uint8Array): Uint8Array {
  if (key.kind !== 'rsa') throw failed('decapsulation')
  const size = Math.ceil(bitLength(key.n) / 8)
  const value = bytesToBigInt(ciphertext)
  if (ciphertext.length !== size || value >= key.n) throw failed('decapsulation')
  return bigIntToBytes(privateOperation(key, value), size)
}

function encapsulateEc (key: EcKey): Encapsulated {
  const { curve } = key
  const suite = suiteOf(curve)
  if (suite === undefined) throw failed('encapsulation')
  const recipient = recipientPoint(key)
  const scalar = randomScalar(curve)
  const own = ecPrivate(curve.oid, scalar)
  const theirs = ecPublic(curve.oid, recipient.encoded)
  const shared = theirs === undefined ? undefined : deriveSecret(own, theirs)
  if (shared === undefined) throw failed('encapsulation')
  const ciphertext = publicBytes(own, 1 + 2 * curve.size)
  return { sharedKey: extractAndExpand(suite, shared, concatBytes(ciphertext, recipient.encoded)), ciphertext }
}

function decapsulateEc (key: EcKey, ciphertext: Uint8Array): Uint8Array {
  const { curve } = key
  const suite = suiteOf(curve)
  if (suite === undefined || ciphertext.length !== 1 + 2 * curve.size) throw failed('decapsulation')
  // The hybrid forms (06, 07) are read as the point they name, and enter the context as they were sent.
  const point = decodePoint(curve, ciphertext)
  if (point === undefined) throw failed('decapsulation')
  const theirs = ecPublic(curve.oid, encodePoint(curve, point.x, point.y, 'uncompressed'))
  const shared = theirs === undefined ? undefined : deriveSecret(handleOf(key, true)!, theirs)
  if (shared === undefined) throw failed('decapsulation')
  return extractAndExpand(suite, shared, concatBytes(ciphertext, recipientPoint(key).encoded))
}

/** X25519's Diffie-Hellman value, which OpenSSL refuses to hand out when a point of small order made it all zeros. */
function x25519Value (own: OkpKey, peer: Uint8Array, operation: Operation): Uint8Array {
  const value = agreedSecret(own, { kind: 'x25519', publicKey: peer } as OkpKey)
  if (value === undefined) throw failed(operation)
  return value
}

function encapsulateX25519 (key: Extract<AsymmetricKey, { kind: 'x25519' }>): Encapsulated {
  const own = { kind: 'x25519', seed: randomBytes(32) } as OkpKey
  const ciphertext = publicBytes(handleOf(own, true)!, 32)
  return { sharedKey: extractAndExpand(x25519Suite(), x25519Value(own, key.publicKey, 'encapsulation'), concatBytes(ciphertext, key.publicKey)), ciphertext }
}

function decapsulateX25519 (key: Extract<AsymmetricKey, { kind: 'x25519' }>, ciphertext: Uint8Array): Uint8Array {
  if (ciphertext.length !== 32) throw failed('decapsulation')
  return extractAndExpand(x25519Suite(), x25519Value(key, ciphertext, 'decapsulation'), concatBytes(ciphertext, key.publicKey))
}

function encapsulateX448 (publicKey: Uint8Array): Encapsulated {
  const scalar = curve448Seed('x448')
  const ciphertext = curve448PublicKey('x448', scalar)
  const value = x448Secret(scalar, publicKey)
  if (value === undefined) throw failed('encapsulation')
  return { sharedKey: extractAndExpand(x448Suite(), value, concatBytes(ciphertext, publicKey)), ciphertext }
}

function decapsulateX448 (key: OkpKey, ciphertext: Uint8Array): Uint8Array {
  const value = ciphertext.length === 56 ? x448Secret(key.seed!, ciphertext) : undefined
  if (value === undefined) throw failed('decapsulation')
  return extractAndExpand(x448Suite(), value, concatBytes(ciphertext, key.publicKey))
}

function encapsulateJob (key: AsymmetricKey): Encapsulated {
  if (isMlKem(key.kind)) {
    const made = encapsulatePq(key.kind, (key as PqKey).publicKey)
    if (made === undefined) throw failed('encapsulation')
    return made
  }
  switch (key.kind) {
    case 'rsa': case 'rsa-pss': return encapsulateRsa(key)
    case 'ec': return encapsulateEc(key)
    case 'x25519': return encapsulateX25519(key)
    case 'x448': return encapsulateX448((key as OkpKey).publicKey)
    default: throw failed('encapsulation')
  }
}

function decapsulateJob (key: AsymmetricKey, ciphertext: Uint8Array): Uint8Array {
  if (isMlKem(key.kind)) {
    const shared = decapsulatePq(key.kind, (key as PqKey).expanded!, ciphertext)
    if (shared === undefined) throw failed('decapsulation')
    return shared
  }
  switch (key.kind) {
    case 'rsa': case 'rsa-pss': return decapsulateRsa(key, ciphertext)
    case 'ec': return decapsulateEc(key, ciphertext)
    case 'x25519': return decapsulateX25519(key, ciphertext)
    case 'x448': return decapsulateX448(key as OkpKey, ciphertext)
    default: throw failed('decapsulation')
  }
}

// ---------------------------------------------------------------------------------------------------- the arguments

/**
 * The key a call's key argument holds, as Node's `prepareAsymmetricKey` takes it: a `KeyObject`, a PEM or DER in a string or
 * a buffer, or an object with the key in `key`. The shape and the type of a `KeyObject` are checked at once; what has to be
 * read from bytes is read by the function this returns, so the caller can check its other arguments first, as Node does.
 */
function keyArgument (key: unknown, need: 'public' | 'private', api: string): () => AsymmetricKey {
  const make = need === 'private' ? createPrivateKey : createPublicKey
  const readFrom = (source: unknown) => (): AsymmetricKey => materialOf(make(source), need)
  const held = (object: KeyObject) => { const material = materialOf(object, need); return () => material }
  if (isKeyObject(key)) return held(key)
  if (isCryptoKey(key)) return held(KeyObject.from(key))
  if (typeof key === 'string' || isBinary(key)) return readFrom(key)
  if (typeof key !== 'object') throw wrongType('key', KEY_TYPES, key)
  if (key === null) throw new TypeError("Cannot destructure property 'key' of 'key' as it is null.")
  const { key: data, format } = key as { key?: unknown, format?: unknown }
  if (isKeyObject(data)) return held(data)
  if (isCryptoKey(data)) return held(KeyObject.from(data))
  if (format !== 'jwk' && typeof data !== 'string' && !isBinary(data)) throw wrongType('key.key', KEY_TYPES, data)
  return readFrom(key)
}

/** `getArrayBufferOrView(ciphertext, 'ciphertext')`: the bytes of a string (UTF-8), a buffer or a view, copied. */
function ciphertextArgument (value: unknown): Uint8Array {
  if (typeof value === 'string') return new Uint8Array(Buffer.from(value))
  if (!isBinary(value)) throw wrongType('ciphertext', DATA_TYPES, value)
  return bytesOf(value).slice()
}

// ---------------------------------------------------------------------------------------------------- the members

export function encapsulate (key: unknown, callback?: unknown): { sharedKey: Buffer, ciphertext: Buffer } | undefined {
  if (callback !== undefined) validateFunction(callback, 'callback')
  const read = keyArgument(key, 'public', 'crypto.encapsulate')
  const material = read()
  return runJob(
    () => encapsulateJob(material),
    ({ sharedKey, ciphertext }) => ({ sharedKey: Buffer.from(sharedKey), ciphertext: Buffer.from(ciphertext) }),
    callback
  )
}

export function decapsulate (key: unknown, ciphertext: unknown, callback?: unknown): Buffer | undefined {
  if (callback !== undefined) validateFunction(callback, 'callback')
  const read = keyArgument(key, 'private', 'crypto.decapsulate')
  const bytes = ciphertextArgument(ciphertext)
  const material = read()
  return runJob(() => decapsulateJob(material, bytes), (sharedKey) => Buffer.from(sharedKey), callback)
}
