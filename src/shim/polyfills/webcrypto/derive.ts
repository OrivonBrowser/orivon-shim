// The bits of `deriveBits` and `deriveKey`.

import { codedError } from '../../node-errors.js'
import { notSupportedError, operationError } from './errors.js'
import { keyFacts, materialOf, shimEntry } from './keys.js'
import { deriveSha3, isSha3 } from './kdf-sha3.js'
import { platform, platformKey } from './platform.js'
import { asNode, failed } from './platform-errors.js'
import type { NormalizedAlgorithm } from './registry.js'

/** The bits an agreement over each curve gives, for a target that asks for all there are. */
const AGREED: Readonly<Record<string, number>> = { 'P-256': 256, 'P-384': 384, 'P-521': 528, X25519: 256 }

/** OpenSSL takes 1024 bytes of HKDF `info` and no more. */
function checkInfo (info: Uint8Array): void {
  if (info.length <= 1024) return
  throw failed(codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "info" is out of range. It must be must not contain more than 1024 bytes. Received ${info.length}`))
}

export async function deriveRaw (algorithm: NormalizedAlgorithm, key: CryptoKey, length: number | null, usage: 'deriveBits' | 'deriveKey'): Promise<Uint8Array> {
  const entry = shimEntry(key)
  const other = algorithm.public as CryptoKey | undefined
  if (entry?.implementation !== undefined) {
    if (entry.implementation.deriveBits === undefined) throw notSupportedError('Unrecognized algorithm name')
    const given = other === undefined ? algorithm : { ...algorithm, public: shimEntry(other)?.record }
    return await entry.implementation.deriveBits(given, entry.record, length)
  }
  // A KDF's key has no length of its own, so `deriveKey` into one from another KDF asks for none.
  if (length === null && (algorithm.name === 'HKDF' || algorithm.name === 'PBKDF2')) throw operationError('length cannot be null')
  if (algorithm.name === 'HKDF' && length !== null && length % 8 === 0) checkInfo(algorithm.info as Uint8Array)
  if (isSha3(algorithm)) {
    const material = entry?.pending?.material ?? materialOf(key)
    if (material === undefined) throw notSupportedError('A SHA-3 derivation needs a key made by this crypto.subtle')
    return await deriveSha3(algorithm, material.data as Uint8Array, length)
  }
  const base = await platformKey(key, entry)
  const params = other === undefined ? algorithm : { ...algorithm, public: await platformKey(other) }
  // A key that may only `deriveKey` cannot `deriveBits`, so it derives an HMAC key, whose bytes are the bits.
  const asked = { operation: 'deriveBits', algorithm } as const
  if (usage === 'deriveBits') return new Uint8Array(await asNode(asked, async () => await platform().deriveBits(params, base, length as number)))
  const made = keyFacts(base).algorithm
  const bits = length ?? AGREED[(made.namedCurve as string | undefined) ?? made.name]
  const target = { name: 'HMAC', hash: 'SHA-256', length: bits } as HmacKeyGenParams
  const carrier = await asNode(asked, async () => await platform().deriveKey(params, base, target, true, ['sign']))
  return new Uint8Array(await platform().exportKey('raw', carrier))
}
