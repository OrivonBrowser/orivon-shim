// The half of `subtle` the platform computes as Node does, with what Node takes and it does not filled in:
// Node's newer format names, and the material of every key it makes, kept beside the key.

import { Buffer } from 'buffer'
import { firstElement } from './der.js'
import { cannotExport, cannotImport, notSupportedError } from './errors.js'
import { keyFacts, shimEntry, type ShimEntry } from './keys.js'
import { remember } from './material.js'
import { asNode } from './platform-errors.js'
import type { NormalizedAlgorithm, ShimKeyFormat } from './registry.js'

export function platform (): SubtleCrypto {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle as SubtleCrypto | undefined
  if (subtle === undefined) throw notSupportedError('crypto.subtle needs a secure context')
  return subtle
}

const bytes = (data: ArrayBuffer): Uint8Array => new Uint8Array(data)
const raw = (data: Uint8Array): Uint8Array<ArrayBuffer> => data as Uint8Array<ArrayBuffer>

const RSA_NUMBERS = ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi'] as const

/** An RSA JWK number without the zero bytes it begins with, which Node reads and Chromium refuses (RFC 7518 forbids them). */
function trimmed (value: unknown): unknown {
  if (typeof value !== 'string' || !value.startsWith('A')) return value
  const given = Buffer.from(value, 'base64url')
  let start = 0
  while (start < given.length - 1 && given[start] === 0) start++
  return start === 0 ? value : given.subarray(start).toString('base64url')
}

function withoutLeadingZeros (jwk: JsonWebKey): JsonWebKey {
  if (jwk.kty !== 'RSA') return jwk
  const copy: Record<string, unknown> = { ...jwk }
  for (const name of RSA_NUMBERS) if (copy[name] !== undefined) copy[name] = trimmed(copy[name])
  return copy
}

export async function platformImport (format: ShimKeyFormat, data: Uint8Array | JsonWebKey, algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[]): Promise<CryptoKey> {
  const name = algorithm.name
  const symmetric = name === 'HMAC' || name.startsWith('AES-')
  let as: string = format
  // Node reads `raw-public` and `raw-secret` as `raw`, except that AES and HMAC have no public key.
  if (format === 'raw-secret' || (format === 'raw-public' && !symmetric)) as = 'raw'
  const known = as === 'jwk' || (as === 'raw' && !name.startsWith('RSA')) || (!symmetric && name !== 'HKDF' && name !== 'PBKDF2' && (as === 'spki' || as === 'pkcs8'))
  if (!known) throw cannotImport(name, as)
  const given = as === 'spki' || as === 'pkcs8' ? firstElement(data as Uint8Array) : as === 'jwk' && name.startsWith('RSA') ? withoutLeadingZeros(data as JsonWebKey) : data
  const asked = { operation: 'importKey', algorithm, format, data } as const
  const key = await asNode(asked, async () => await platform().importKey(as as 'raw', given as Uint8Array<ArrayBuffer>, algorithm, extractable, [...usages]))
  return remember(key, format, given)
}

/** A generated key is made extractable, so that its material can be kept, then imported as it was asked for. */
export async function platformGenerate (algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[]): Promise<CryptoKey | CryptoKeyPair> {
  const subtle = platform()
  const made = await asNode({ operation: 'generateKey', algorithm }, async () => await subtle.generateKey(algorithm, true, [...usages])) as CryptoKey | CryptoKeyPair
  const keep = async (key: CryptoKey, format: 'raw' | 'spki' | 'pkcs8'): Promise<CryptoKey> => {
    const data = bytes(await subtle.exportKey(format, key))
    const fresh = keyFacts(key)
    const out = fresh.extractable === extractable || fresh.type === 'public' ? key : await subtle.importKey(format, raw(data), algorithm, extractable, [...fresh.usages])
    return remember(out, format === 'raw' ? 'raw-secret' : format, data)
  }
  if ('publicKey' in made) return { publicKey: await keep(made.publicKey, 'spki'), privateKey: await keep(made.privateKey, 'pkcs8') }
  return await keep(made, 'raw')
}

/** The platform's key behind `key`: itself, or what a key `toCryptoKey` made imports into. */
export async function platformKey (key: CryptoKey, entry: ShimEntry | undefined = shimEntry(key)): Promise<CryptoKey> {
  if (entry === undefined) return key
  const pending = entry.pending
  if (pending === undefined) throw notSupportedError('Unrecognized algorithm name')
  return await (pending.key ??= platformImport(pending.material.format, pending.material.data, pending.algorithm, entry.record.extractable, entry.record.usages))
}

export async function platformExport (format: ShimKeyFormat, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey> {
  const { algorithm: { name }, type } = keyFacts(key)
  const refused = (): DOMException => cannotExport(name, type, format)
  const rawKind = type === 'secret' ? format === 'raw' || format === 'raw-secret' : type === 'public' && !name.startsWith('RSA') && (format === 'raw' || format === 'raw-public')
  if (format === 'jwk') return await platform().exportKey('jwk', key)
  if (rawKind) return await platform().exportKey('raw', key)
  if ((format === 'spki' && type === 'public') || (format === 'pkcs8' && type === 'private')) return await platform().exportKey(format, key)
  throw refused()
}

const CARRIER = { name: 'HMAC', hash: 'SHA-256' }

/**
 * A wrapping key of the platform's may only wrap and unwrap, so bytes go through it as an HMAC key: any length
 * of bytes is one, and its `raw` form is the bytes again.
 */
export async function platformWrapBytes (data: Uint8Array, key: CryptoKey, algorithm: NormalizedAlgorithm): Promise<Uint8Array> {
  const carrier = await platform().importKey('raw', raw(data), CARRIER, true, ['sign'])
  return bytes(await asNode({ operation: 'wrapKey', algorithm, data }, async () => await platform().wrapKey('raw', carrier, key, algorithm)))
}

export async function platformUnwrapBytes (data: Uint8Array, key: CryptoKey, algorithm: NormalizedAlgorithm): Promise<Uint8Array> {
  const carrier = await asNode({ operation: 'unwrapKey', algorithm, data }, async () => await platform().unwrapKey('raw', raw(data), key, algorithm, CARRIER, true, ['sign']))
  return bytes(await platform().exportKey('raw', carrier))
}
