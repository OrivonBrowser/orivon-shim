// Ed25519 for `crypto.sign` and `crypto.verify` (RFC 8032, pure Ed25519, no context): a signature is the 32-byte
// encoding of a point R and the 32-byte scalar S, both little-endian, over the curve arithmetic of crypto-curves.ts.
// Signing is deterministic, so the bytes are Node's. Verification checks that [S]B - [k]A encodes to the signature's R, as
// OpenSSL does, so a non-canonical R or an S that is not below the group order does not verify. The one scalar a
// signature keeps secret, the nonce r, is multiplied by the fixed-length ladder of crypto-curves.ts; verification
// multiplies public values only. `bigint` arithmetic is not constant-time: README.md's Design notes on T26 say what
// grade `crypto` is.

import { Buffer } from 'buffer'
import cryptoBrowserify from 'crypto-browserify'
import { bigIntToBytes, bytesToBigInt, concatBytes } from './crypto-asn1.js'
import { BX25519, BY25519, D25519, type Edwards, L25519 as L, P25519, edwardsAdd, edwardsMultiply, invert, mod, power } from './crypto-curves.js'

const IDENTITY: Edwards = [0n, 1n, 1n, 0n]
const BASE: Edwards = [BX25519, BY25519, 1n, (BX25519 * BY25519) % P25519]
const SQRT_MINUS_ONE = power(2n, (P25519 - 1n) / 4n, P25519)

const sha512 = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(cryptoBrowserify.createHash('sha512').update(Buffer.from(concatBytes(...parts))).digest())
const littleEndian = (bytes: Uint8Array): bigint => bytesToBigInt(bytes.toReversed())
const toLittleEndian = (value: bigint, length: number): Uint8Array => bigIntToBytes(value, length).toReversed()

/** `scalar` times `point`, which may hold a component of order 8 (a public key from outside), so no reduction modulo L: for public scalars only, as it takes time by their bit length. */
function multiplyPublic (scalar: bigint, point: Edwards): Edwards {
  let result = IDENTITY
  for (let bit = scalar.toString(2).length - 1; bit >= 0; bit--) {
    result = edwardsAdd(result, result)
    if (((scalar >> BigInt(bit)) & 1n) === 1n) result = edwardsAdd(result, point)
  }
  return result
}

function encodePoint (point: Edwards): Uint8Array {
  const zInverse = invert(point[2], P25519)
  const x = (point[0] * zInverse) % P25519
  const y = (point[1] * zInverse) % P25519
  const encoded = toLittleEndian(y, 32)
  encoded[31] = encoded[31]! | (Number(x & 1n) << 7)
  return encoded
}

/** The point 32 bytes encode, or `undefined` for bytes that encode none (a y that is not below p, or a y no x answers). */
function decodePoint (bytes: Uint8Array): Edwards | undefined {
  const y = littleEndian(Uint8Array.from(bytes, (byte, at) => at === 31 ? byte & 0x7f : byte))
  if (y >= P25519) return undefined
  const ySquared = (y * y) % P25519
  const numerator = mod(ySquared - 1n, P25519)
  const denominator = (D25519 * ySquared + 1n) % P25519
  const square = (numerator * invert(denominator, P25519)) % P25519
  let x = power(square, (P25519 + 3n) / 8n, P25519)
  if ((x * x) % P25519 !== square) x = (x * SQRT_MINUS_ONE) % P25519
  if ((x * x) % P25519 !== square) return undefined
  const odd = (bytes[31]! & 0x80) !== 0
  if (x === 0n && odd) return undefined
  if (((x & 1n) === 1n) !== odd) x = P25519 - x
  return [x, y, 1n, (x * y) % P25519]
}

/** The scalar and the prefix a seed expands to. */
function expand (seed: Uint8Array): { scalar: bigint, prefix: Uint8Array } {
  const digest = sha512(seed)
  const lower = digest.slice(0, 32)
  lower[0] = lower[0]! & 248
  lower[31] = (lower[31]! & 127) | 64
  return { scalar: littleEndian(lower), prefix: digest.slice(32) }
}

/** The 64-byte signature of `message` by the key made of `seed`, whose public key is `publicKey`. */
export function signEd25519 (seed: Uint8Array, publicKey: Uint8Array, message: Uint8Array): Uint8Array {
  const { scalar, prefix } = expand(seed)
  const r = littleEndian(sha512(prefix, message)) % L
  const encodedR = encodePoint(edwardsMultiply(r, BASE))
  const k = littleEndian(sha512(encodedR, publicKey, message)) % L
  return concatBytes(encodedR, toLittleEndian((r + k * scalar) % L, 32))
}

/** Whether `signature` is the signature of `message` by `publicKey`. */
export function verifyEd25519 (publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (signature.length !== 64) return false
  const s = littleEndian(signature.subarray(32))
  if (s >= L) return false
  const a = decodePoint(publicKey)
  if (a === undefined) return false
  const k = littleEndian(sha512(signature.subarray(0, 32), publicKey, message)) % L
  const negated: Edwards = [mod(-a[0], P25519), a[1], a[2], mod(-a[3], P25519)]
  const encoded = encodePoint(edwardsAdd(multiplyPublic(s, BASE), multiplyPublic(k, negated)))
  return encoded.every((byte, at) => byte === signature[at])
}
