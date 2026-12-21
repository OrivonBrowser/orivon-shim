// The bits of `deriveBits` and `deriveKey`.

import { notSupportedError } from './errors.js'
import { materialOf, shimEntry } from './keys.js'
import { deriveSha3, isSha3 } from './kdf-sha3.js'
import { platform, platformKey } from './platform.js'
import type { NormalizedAlgorithm } from './registry.js'

/** The bits an agreement over each curve gives, for a target that asks for all there are. */
const AGREED: Readonly<Record<string, number>> = { 'P-256': 256, 'P-384': 384, 'P-521': 528, X25519: 256 }

export async function deriveRaw (algorithm: NormalizedAlgorithm, key: CryptoKey, length: number | null, usage: 'deriveBits' | 'deriveKey'): Promise<Uint8Array> {
  const entry = shimEntry(key)
  const other = algorithm.public as CryptoKey | undefined
  if (entry?.implementation !== undefined) {
    if (entry.implementation.deriveBits === undefined) throw notSupportedError('Unrecognized algorithm name')
    const given = other === undefined ? algorithm : { ...algorithm, public: shimEntry(other)?.record }
    return await entry.implementation.deriveBits(given, entry.record, length)
  }
  if (isSha3(algorithm)) {
    const material = entry?.pending?.material ?? materialOf(key)
    if (material === undefined) throw notSupportedError('A SHA-3 derivation needs a key made by this crypto.subtle')
    return await deriveSha3(algorithm, material.data as Uint8Array, length)
  }
  const base = await platformKey(key, entry)
  const params = other === undefined ? algorithm : { ...algorithm, public: await platformKey(other) }
  // A key that may only `deriveKey` cannot `deriveBits`, so it derives an HMAC key, whose bytes are the bits.
  if (usage === 'deriveBits') return new Uint8Array(await platform().deriveBits(params, base, length as number))
  const bits = length ?? AGREED[(base.algorithm as EcKeyAlgorithm).namedCurve ?? base.algorithm.name]
  const carrier = await platform().deriveKey(params, base, { name: 'HMAC', hash: 'SHA-256', length: bits } as HmacKeyGenParams, true, ['sign'])
  return new Uint8Array(await platform().exportKey('raw', carrier))
}
