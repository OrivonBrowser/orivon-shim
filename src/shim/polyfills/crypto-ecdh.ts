/// <reference path="./crypto-elliptic.d.ts" />
// `crypto.ECDH`, `createECDH` and `getCurves` over `elliptic`: the class Node's `createECDH` makes, with its argument
// checks, its point formats and its errors, for the six curves elliptic has. Node has OpenSSL's 82; a curve of those
// the page lacks is refused by name, and any other name is Node's "Invalid EC curve name".
//
// The arithmetic is JavaScript, so it is not constant-time. A private key comes from the page's own random source.

import { type KeyHandle, deriveSecret } from '../crypto-engine/keys-pkey.js'
import { ecPrivate, ecPublic, publicBytes } from './crypto-key-handle.js'
import elliptic from 'elliptic'
import type { BigNumber, BigNumberConstructor, Point } from 'elliptic'
import { invalidArgType } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { bytesOf, encodeBytes } from './crypto-bytes.js'

/** The curves Node's `getCurves()` lists, which the page has none of except those in CURVES. */
const OPENSSL_CURVES = new Set((
  'Oakley-EC2N-3 Oakley-EC2N-4 SM2 brainpoolP160r1 brainpoolP160t1 brainpoolP192r1 brainpoolP192t1 brainpoolP224r1 ' +
  'brainpoolP224t1 brainpoolP256r1 brainpoolP256t1 brainpoolP320r1 brainpoolP320t1 brainpoolP384r1 brainpoolP384t1 ' +
  'brainpoolP512r1 brainpoolP512t1 c2pnb163v1 c2pnb163v2 c2pnb163v3 c2pnb176v1 c2pnb208w1 c2pnb272w1 c2pnb304w1 ' +
  'c2pnb368w1 c2tnb191v1 c2tnb191v2 c2tnb191v3 c2tnb239v1 c2tnb239v2 c2tnb239v3 c2tnb359v1 c2tnb431r1 prime192v1 ' +
  'prime192v2 prime192v3 prime239v1 prime239v2 prime239v3 prime256v1 secp112r1 secp112r2 secp128r1 secp128r2 ' +
  'secp160k1 secp160r1 secp160r2 secp192k1 secp224k1 secp224r1 secp256k1 secp384r1 secp521r1 sect113r1 sect113r2 ' +
  'sect131r1 sect131r2 sect163k1 sect163r1 sect163r2 sect193r1 sect193r2 sect233k1 sect233r1 sect239k1 sect283k1 ' +
  'sect283r1 sect409k1 sect409r1 sect571k1 sect571r1 wap-wsg-idm-ecid-wtls1 wap-wsg-idm-ecid-wtls10 ' +
  'wap-wsg-idm-ecid-wtls11 wap-wsg-idm-ecid-wtls12 wap-wsg-idm-ecid-wtls3 wap-wsg-idm-ecid-wtls4 ' +
  'wap-wsg-idm-ecid-wtls5 wap-wsg-idm-ecid-wtls6 wap-wsg-idm-ecid-wtls7 wap-wsg-idm-ecid-wtls8 wap-wsg-idm-ecid-wtls9'
).split(' '))

/** Node's name of each curve elliptic has, and elliptic's name for it. */
const CURVES: ReadonlyMap<string, string> = new Map([
  ['prime192v1', 'p192'], ['prime256v1', 'p256'], ['secp224r1', 'p224'],
  ['secp256k1', 'secp256k1'], ['secp384r1', 'p384'], ['secp521r1', 'p521']
])

/** Their object identifiers, by which OpenSSL reads a key. */
const OIDS: Readonly<Record<string, string>> = {
  prime192v1: '1.2.840.10045.3.1.1', prime256v1: '1.2.840.10045.3.1.7', secp224r1: '1.3.132.0.33',
  secp256k1: '1.3.132.0.10', secp384r1: '1.3.132.0.34', secp521r1: '1.3.132.0.35'
}

interface CurveInfo {
  readonly oid: string
  readonly ec: InstanceType<typeof elliptic.ec>
  readonly BN: BigNumberConstructor
  /** The field's prime, the base point's order and the bytes a coordinate takes. */
  readonly p: bigint
  readonly n: bigint
  readonly size: number
}

type Format = 'compressed' | 'uncompressed' | 'hybrid'

const known = new Map<string, CurveInfo>()

function bigOf (value: BigNumber): bigint {
  return BigInt(`0x${value.toString(16)}`)
}

function bigFromBytes (bytes: ArrayLike<number>): bigint {
  let hex = ''
  for (let at = 0; at < bytes.length; at++) hex += (bytes[at] as number).toString(16).padStart(2, '0')
  return BigInt(`0x${hex === '' ? '0' : hex}`)
}

function bytesFromBig (value: bigint): Uint8Array {
  const hex = value.toString(16)
  const padded = hex.length % 2 === 0 ? hex : `0${hex}`
  const bytes = new Uint8Array(padded.length / 2)
  for (let at = 0; at < bytes.length; at++) bytes[at] = parseInt(padded.slice(2 * at, 2 * at + 2), 16)
  return bytes
}

/** elliptic's tables of a curve are built once: making one costs a fixed-base precomputation. */
function curveNamed (name: string): CurveInfo {
  const inside = known.get(name)
  if (inside !== undefined) return inside
  const wanted = CURVES.get(name)
  if (wanted === undefined) {
    if (OPENSSL_CURVES.has(name)) {
      throw refuseShim('crypto.createECDH', 'unimplemented', `crypto.createECDH does not have the curve ${name}: it has ${Array.from(CURVES.keys()).sort().join(', ')}.`)
    }
    throw codedError(TypeError, 'ERR_CRYPTO_INVALID_CURVE', 'Invalid EC curve name')
  }
  const ec = new elliptic.ec(wanted)
  const p = bigOf(ec.curve.p)
  const made: CurveInfo = {
    oid: OIDS[name]!,
    ec, BN: ec.n.constructor as BigNumberConstructor, p, n: bigOf(ec.n), size: Math.ceil(p.toString(2).length / 8)
  }
  known.set(name, made)
  return made
}

function checkedCurveName (curve: unknown): string {
  if (typeof curve !== 'string') throw invalidArgType('curve', 'of type string', curve)
  return curve
}

function pointFormat (format: unknown): Format {
  if (format) {
    if (format === 'compressed' || format === 'hybrid') return format
    if (format !== 'uncompressed') throw codedError(TypeError, 'ERR_CRYPTO_ECDH_INVALID_FORMAT', `Invalid ECDH format: ${String(format)}`)
  }
  return 'uncompressed'
}

function operationFailed (what: string): Error & { code: string } {
  return codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', what)
}

/** The point `bytes` hold in any of the three formats, or `undefined` when they are not a point of the curve. One zero byte is the point at infinity. */
function decodePoint (curve: CurveInfo, bytes: Uint8Array): Point | undefined {
  if (bytes.length === 1 && bytes[0] === 0) return curve.ec.curve.point(null, null)
  const first = bytes[0]
  const whole = (first === 4 || first === 6 || first === 7) && bytes.length === 1 + 2 * curve.size
  const compressed = (first === 2 || first === 3) && bytes.length === 1 + curve.size
  if (!whole && !compressed) return undefined
  // A coordinate not below the prime is not a field element, which elliptic would take modulo the prime.
  if (bigFromBytes(bytes.subarray(1, 1 + curve.size)) >= curve.p) return undefined
  if (whole && bigFromBytes(bytes.subarray(1 + curve.size)) >= curve.p) return undefined
  try {
    const point = curve.ec.curve.decodePoint(Array.from(bytes))
    return curve.ec.curve.validate(point) ? point : undefined
  } catch {
    return undefined
  }
}

function encodePoint (point: Point, format: Format): Uint8Array {
  if (point.isInfinity()) return Uint8Array.of(0)
  const bytes = point.encode('array', format === 'compressed')
  // A hybrid point is the whole one with the parity of y in its first byte.
  if (format === 'hybrid') bytes[0] = (bytes[bytes.length - 1] as number) % 2 === 0 ? 6 : 7
  return Uint8Array.from(bytes)
}

/** A private key drawn uniformly from 1 to n - 1: random bytes cut to the order's bit length, drawn again when out of range. */
function randomPrivateKey (curve: CurveInfo): bigint {
  const bits = curve.n.toString(2).length
  const bytes = new Uint8Array(Math.ceil(bits / 8))
  const spare = 8 * bytes.length - bits
  for (;;) {
    globalThis.crypto.getRandomValues(bytes)
    bytes[0] = (bytes[0] as number) & (0xFF >> spare)
    const key = bigFromBytes(bytes)
    if (key >= 1n && key < curve.n) return key
  }
}

interface Handle {
  readonly curve: CurveInfo
  priv: bigint | undefined
  pub: Point | undefined
  /** True while `pub` is the point of `priv`: set by a private key, undone by a public one. */
  derived: boolean
}

const handles = new WeakMap<object, Handle>()

/** The state behind an ECDH, or the TypeError a method called on anything else raises. */
function handleOf (self: unknown, method: string): Handle {
  const handle = typeof self === 'object' && self !== null ? handles.get(self) : undefined
  if (handle === undefined) throw new TypeError(`Cannot read properties of undefined (reading '${method}')`)
  return handle
}

/** OpenSSL's key of the private scalar `value`. */
const privateKeyOf = (curve: CurveInfo, value: bigint): KeyHandle => ecPrivate(curve.oid, bytesFromBig(value))

/** The public point of the private scalar, computed by OpenSSL. */
function publicOf (curve: CurveInfo, value: bigint): Point {
  return decodePoint(curve, publicBytes(privateKeyOf(curve, value), 1 + 2 * curve.size))!
}

function setPrivate (handle: Handle, key: bigint): void {
  handle.priv = key
  handle.pub = publicOf(handle.curve, key)
  handle.derived = true
}

/** OpenSSL's `EC_KEY_check_key`: a public point, not at infinity, and the one the private key makes. */
function pairIsValid (handle: Handle): boolean {
  const { pub, priv } = handle
  if (pub === undefined || pub.isInfinity()) return false
  if (priv === undefined || handle.derived) return true
  return pub.eq(publicOf(handle.curve, priv))
}

export interface ECDHInstance {
  generateKeys: (encoding?: unknown, format?: unknown) => Buffer | string
  computeSecret: (key: unknown, inputEncoding?: unknown, outputEncoding?: unknown) => Buffer | string
  getPublicKey: (encoding?: unknown, format?: unknown) => Buffer | string
  getPrivateKey: (encoding?: unknown) => Buffer | string
  setPublicKey: (key: unknown, encoding?: unknown) => ECDHInstance
  setPrivateKey: (key: unknown, encoding?: unknown) => ECDHInstance
}

export interface ECDHClass {
  (curve: string): ECDHInstance
  new (curve: string): ECDHInstance
  prototype: ECDHInstance
  convertKey: (key: unknown, curve: unknown, inputEncoding?: unknown, outputEncoding?: unknown, format?: unknown) => Buffer | string
}

// A function with its methods on the prototype, as Node writes it: callable without `new`, and its methods are own and enumerable.
// A declaration, so that a bundler keeps its name `ECDH`.
function ECDH (this: unknown, curve: string): ECDHInstance {
  if (!(this instanceof ECDH)) return Reflect.construct(ECDH, [curve]) as ECDHInstance
  const named = checkedCurveName(curve)
  handles.set(this, { curve: curveNamed(named), priv: undefined, pub: undefined, derived: false })
  return this as ECDHInstance
}

const ECDHClass = ECDH as unknown as ECDHClass
export { ECDHClass as ECDH }

ECDHClass.prototype.generateKeys = function generateKeys (this: ECDHInstance, encoding?: unknown, format?: unknown) {
  const handle = handleOf(this, 'generateKeys')
  setPrivate(handle, randomPrivateKey(handle.curve))
  return this.getPublicKey(encoding, format)
}

ECDHClass.prototype.computeSecret = function computeSecret (this: ECDHInstance, key: unknown, inputEncoding?: unknown, outputEncoding?: unknown) {
  const handle = handleOf(this, 'computeSecret')
  const bytes = bytesOf(key, 'key', inputEncoding)
  if (!pairIsValid(handle)) throw codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYPAIR', 'Invalid key pair')
  const other = decodePoint(handle.curve, bytes)
  if (other === undefined) throw codedError(Error, 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY', 'Public key is not valid for specified curve')
  if (handle.priv === undefined || other.isInfinity()) throw operationFailed('Failed to compute ECDH key')
  const peer = ecPublic(handle.curve.oid, encodePoint(other, 'uncompressed'))
  const secret = peer === undefined ? undefined : deriveSecret(privateKeyOf(handle.curve, handle.priv), peer)
  if (secret === undefined) throw operationFailed('Failed to compute ECDH key')
  return encodeBytes(secret, outputEncoding)
}

ECDHClass.prototype.getPublicKey = function getPublicKey (this: ECDHInstance, encoding?: unknown, format?: unknown) {
  const handle = handleOf(this, 'getPublicKey')
  const form = pointFormat(format)
  if (handle.pub === undefined) throw operationFailed('Failed to get ECDH public key')
  return encodeBytes(encodePoint(handle.pub, form), encoding)
}

ECDHClass.prototype.getPrivateKey = function getPrivateKey (this: ECDHInstance, encoding?: unknown) {
  const handle = handleOf(this, 'getPrivateKey')
  if (handle.priv === undefined) throw operationFailed('Failed to get ECDH private key')
  return encodeBytes(bytesFromBig(handle.priv), encoding)
}

ECDHClass.prototype.setPublicKey = function setPublicKey (this: ECDHInstance, key: unknown, encoding?: unknown) {
  const handle = handleOf(this, 'setPublicKey')
  const point = decodePoint(handle.curve, bytesOf(key, 'key', encoding))
  if (point === undefined) throw operationFailed('Failed to convert Buffer to EC_POINT')
  handle.pub = point
  handle.derived = false
  return this
}

ECDHClass.prototype.setPrivateKey = function setPrivateKey (this: ECDHInstance, key: unknown, encoding?: unknown) {
  const handle = handleOf(this, 'setPrivateKey')
  const value = bigFromBytes(bytesOf(key, 'key', encoding))
  if (value < 1n || value >= handle.curve.n) throw codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYTYPE', 'Private key is not valid for specified curve.')
  setPrivate(handle, value)
  return this
}

ECDHClass.convertKey = function convertKey (key: unknown, curve: unknown, inputEncoding?: unknown, outputEncoding?: unknown, format?: unknown) {
  const named = checkedCurveName(curve)
  const bytes = bytesOf(key, 'key', inputEncoding)
  const form = pointFormat(format)
  // An empty key is an empty string, whatever the curve and the encoding.
  if (bytes.length === 0) return ''
  const point = decodePoint(curveNamed(named), bytes)
  if (point === undefined) throw operationFailed('Failed to convert Buffer to EC_POINT')
  return encodeBytes(encodePoint(point, form), outputEncoding)
}

export function createECDH (curve: string): ECDHInstance {
  return new ECDHClass(curve)
}

/** The curves the page's ECDH has, sorted as Node sorts its own list: by code unit. */
export function getCurves (): string[] {
  return Array.from(CURVES.keys()).sort()
}
