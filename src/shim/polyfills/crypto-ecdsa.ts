// ECDSA for `crypto.sign` and `crypto.verify` over the curves of crypto-curves.ts (P-256, P-384, P-521, secp256k1): a
// signature is r and s, written as a DER `SEQUENCE` of two `INTEGER`s or, with `dsaEncoding: 'ieee-p1363'`, as r and s
// side by side, each as long as the curve's order. The nonce is drawn from the platform's random source, as OpenSSL
// draws it, so two signatures of one message differ. A signature that is not in canonical DER does not verify, as
// OpenSSL's does not. Not constant-time: README.md's Design notes on T26 say what grade `crypto` is.

import { DerError, INTEGER, SEQUENCE, asBigInt, bigIntToBytes, bytesToBigInt, childrenOf, concatBytes, integer, parseAsn1, sequence } from './crypto-asn1.js'
import { type Curve, add, decodePoint, invert, mod, multiply } from './crypto-curves.js'
import type { EcKey } from './crypto-key-encoding.js'

export type DsaEncoding = 'der' | 'ieee-p1363'

const bitLength = (value: bigint): number => value.toString(2).length

/** The leftmost bits of the message hash that fit the order of the curve, as an integer. */
function hashValue (curve: Curve, hash: Uint8Array): bigint {
  const value = bytesToBigInt(hash)
  const extra = hash.length * 8 - bitLength(curve.n)
  return extra > 0 ? value >> BigInt(extra) : value
}

/** A nonce in 1 to n - 1: random bits as long as n, drawn again while they fall outside. */
function nonce (curve: Curve): bigint {
  const bits = bitLength(curve.n)
  const bytes = new Uint8Array(Math.ceil(bits / 8))
  for (;;) {
    globalThis.crypto.getRandomValues(bytes)
    bytes[0] = bytes[0]! & (0xff >> (bytes.length * 8 - bits))
    const k = bytesToBigInt(bytes)
    if (k > 0n && k < curve.n) return k
  }
}

function encodeSignature (curve: Curve, r: bigint, s: bigint, encoding: DsaEncoding): Uint8Array {
  return encoding === 'der' ? sequence(integer(r), integer(s)) : concatBytes(bigIntToBytes(r, curve.size), bigIntToBytes(s, curve.size))
}

/** r and s of `signature`, or `undefined` where it is not a signature in the encoding: wrong length, not canonical DER, a part outside 1 to n - 1. */
function decodeSignature (curve: Curve, signature: Uint8Array, encoding: DsaEncoding): { r: bigint, s: bigint } | undefined {
  let r: bigint
  let s: bigint
  if (encoding === 'ieee-p1363') {
    if (signature.length !== 2 * curve.size) return undefined
    r = bytesToBigInt(signature.subarray(0, curve.size))
    s = bytesToBigInt(signature.subarray(curve.size))
  } else {
    try {
      const outer = parseAsn1(signature)
      const parts = outer.tag === SEQUENCE ? childrenOf(outer) : []
      if (parts.length !== 2 || parts.some((part) => part.tag !== INTEGER)) return undefined
      r = asBigInt(parts[0]!)
      s = asBigInt(parts[1]!)
    } catch (error) {
      if (error instanceof DerError) return undefined
      throw error
    }
    const canonical = sequence(integer(r), integer(s))
    if (canonical.length !== signature.length || canonical.some((byte, at) => byte !== signature[at])) return undefined
  }
  return r > 0n && r < curve.n && s > 0n && s < curve.n ? { r, s } : undefined
}

/** The signature of `hash`, the message hashed with the digest, by the private key. */
export function signEcdsa (key: EcKey, hash: Uint8Array, encoding: DsaEncoding): Uint8Array {
  const { curve } = key
  const z = hashValue(curve, hash)
  const d = bytesToBigInt(key.d!)
  for (;;) {
    const k = nonce(curve)
    const point = multiply(curve, k, curve.gx, curve.gy)
    if (point === undefined) continue
    const r = point.x % curve.n
    if (r === 0n) continue
    const s = mod(invert(k, curve.n) * (z + r * d), curve.n)
    if (s !== 0n) return encodeSignature(curve, r, s, encoding)
  }
}

/** Whether `signature` is the signature of `hash` by the key. */
export function verifyEcdsa (key: EcKey, hash: Uint8Array, signature: Uint8Array, encoding: DsaEncoding): boolean {
  const { curve } = key
  const parts = decodeSignature(curve, signature, encoding)
  const q = decodePoint(curve, key.point)
  if (parts === undefined || q === undefined) return false
  const w = invert(parts.s, curve.n)
  const u1 = multiply(curve, mod(hashValue(curve, hash) * w, curve.n), curve.gx, curve.gy)
  const u2 = multiply(curve, mod(parts.r * w, curve.n), q.x, q.y)
  const sum = add(curve, u1 === undefined ? null : [u1.x, u1.y, 1n], u2 === undefined ? null : [u2.x, u2.y, 1n])
  if (sum === null) return false
  const x = (sum[0] * invert((sum[2] * sum[2]) % curve.p, curve.p)) % curve.p
  return x % curve.n === parts.r
}
