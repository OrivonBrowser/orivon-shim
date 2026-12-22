// What the secret keys computed here share: making one, reading one in from bytes or a JWK with Node's checks
// (lib/internal/crypto/{aes,mac,chacha20_poly1305}.js, MIT), and writing one out.

import { codedError } from '../../node-errors.js'
import { cannotExport, cannotImport, dataError } from './errors.js'
import type { KeyRecord, NormalizedAlgorithm, ShimKeyFormat } from './registry.js'
import { checkUsages } from './usages.js'

export function randomBytes (length: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let at = 0; at < length; at += 65_536) globalThis.crypto.getRandomValues(out.subarray(at, at + 65_536))
  return out
}

export function toBase64Url (bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function fromBase64Url (text: string): Uint8Array {
  const clean = text.replaceAll('-', '+').replaceAll('_', '/').replace(/[^A-Za-z0-9+/]/g, '')
  const binary = atob(clean.slice(0, clean.length - (clean.length % 4 === 1 ? 1 : 0)))
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

const KEY_OPS = ['sign', 'verify', 'encrypt', 'decrypt', 'wrapKey', 'unwrapKey', 'deriveKey', 'deriveBits']

function checkKeyOps (operations: readonly string[] | undefined, usages: readonly KeyUsage[]): void {
  if (operations === undefined) return
  const known = operations.filter((operation) => KEY_OPS.includes(operation))
  if (new Set(known).size !== known.length) throw dataError('Duplicate key operation')
  if (usages.some((usage) => !operations.includes(usage))) throw dataError('Key operations and usage mismatch')
}

export interface SecretImport {
  readonly name: string
  /** The formats that carry the bytes themselves. */
  readonly formats: readonly ShimKeyFormat[]
  readonly use: 'enc' | 'sig'
  /** The JWK `alg` of a key of this many bytes. */
  readonly alg: (length: number) => string | undefined
}

/** The bytes of a secret key given in one of `spec`'s formats or as a JWK. */
export function secretFrom (spec: SecretImport, format: ShimKeyFormat, keyData: Uint8Array | JsonWebKey, extractable: boolean, usages: readonly KeyUsage[]): Uint8Array {
  if (spec.formats.includes(format)) return keyData as Uint8Array
  if (format !== 'jwk') throw cannotImport(spec.name, format)
  const jwk = keyData as JsonWebKey
  if (jwk.kty === undefined || jwk.kty === '') throw dataError('Invalid keyData')
  if (jwk.kty !== 'oct') throw dataError('Invalid JWK "kty" Parameter')
  if (usages.length > 0 && jwk.use !== undefined && jwk.use !== spec.use) throw dataError('Invalid JWK "use" Parameter')
  checkKeyOps(jwk.key_ops, usages)
  if (jwk.ext === false && extractable) throw dataError('JWK "ext" Parameter and extractable mismatch')
  if (typeof jwk.k !== 'string') throw dataError('Invalid keyData', codedError(TypeError, 'ERR_CRYPTO_INVALID_JWK', 'Invalid JWK secret key format'))
  const bytes = fromBase64Url(jwk.k)
  const expected = spec.alg(bytes.length)
  if (jwk.alg !== undefined && expected !== undefined && jwk.alg !== expected) throw dataError('JWK "alg" does not match the requested algorithm')
  return bytes
}

export function secretRecord (algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[], bytes: Uint8Array): KeyRecord {
  return { type: 'secret', algorithm, extractable, usages, material: bytes }
}

export function exportSecret (key: KeyRecord, format: ShimKeyFormat, formats: readonly ShimKeyFormat[], alg: string | undefined): Uint8Array | JsonWebKey {
  const bytes = key.material as Uint8Array
  if (formats.includes(format)) return new Uint8Array(bytes)
  if (format !== 'jwk') throw cannotExport(key.algorithm.name, key.type, format)
  return { key_ops: [...key.usages], ext: key.extractable, ...(alg === undefined ? {} : { alg }), kty: 'oct', k: toBase64Url(bytes) }
}

export const usagesFor = (usages: readonly KeyUsage[], allowed: readonly string[], kind: string): KeyUsage[] =>
  checkUsages(usages, allowed, `Unsupported key usage for ${kind} key`)

/** An HKDF, PBKDF2 or Argon2 input key: never extractable, and only to derive from. */
export function genericSecret (name: string, bytes: Uint8Array, extractable: boolean, usages: readonly KeyUsage[]): KeyRecord {
  if (extractable) throw new DOMException(`${name} keys are not extractable`, 'SyntaxError')
  return secretRecord({ name }, false, usagesFor(usages, ['deriveKey', 'deriveBits'], `a ${name}`), bytes)
}
