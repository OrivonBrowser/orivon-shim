// ECDSA for `crypto.sign` and `crypto.verify` over the curves of crypto-curves.ts (P-256, P-384, P-521, secp256k1): a
// signature is r and s, written as a DER `SEQUENCE` of two `INTEGER`s or, with `dsaEncoding: 'ieee-p1363'`, as r and s
// side by side, each as long as the curve's order. OpenSSL signs and verifies (../crypto-engine/), so two signatures of
// one message differ, as they do in Node. A signature that is not in canonical DER does not verify, as
// OpenSSL's does not.

import { DerError, INTEGER, SEQUENCE, asBigInt, bigIntToBytes, bytesToBigInt, childrenOf, concatBytes, integer, parseAsn1, sequence } from './crypto-asn1.js'
import { signHash, verifyHash } from '../crypto-engine/keys-pkey.js'
import type { Curve } from './crypto-curves.js'
import type { EcKey } from './crypto-key-encoding.js'
import { handleOf } from './crypto-key-handle.js'

export type DsaEncoding = 'der' | 'ieee-p1363'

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

/** The signature of `hash`, the message hashed with the digest, by the private key. OpenSSL draws the nonce. */
export function signEcdsa (key: EcKey, hash: Uint8Array, encoding: DsaEncoding): Uint8Array {
  const signature = signHash(handleOf(key, true)!, hash)
  if (encoding === 'der') return signature
  const [r, s] = childrenOf(parseAsn1(signature)).map(asBigInt)
  return encodeSignature(key.curve, r!, s!, encoding)
}

/** Whether `signature` is the signature of `hash` by the key. */
export function verifyEcdsa (key: EcKey, hash: Uint8Array, signature: Uint8Array, encoding: DsaEncoding): boolean {
  const parts = decodeSignature(key.curve, signature, encoding)
  const handle = handleOf(key, false)
  if (parts === undefined || handle === undefined) return false
  return verifyHash(handle, hash, encodeSignature(key.curve, parts.r, parts.s, 'der'))
}
