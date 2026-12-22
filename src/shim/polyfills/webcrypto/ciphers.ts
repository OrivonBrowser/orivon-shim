// The ciphers computed here: ChaCha20-Poly1305, AES-OCB, and AES with a 192-bit key, which Chromium's Web Crypto
// refuses (lib/internal/crypto/{aes,chacha20_poly1305}.js of Node, MIT).

import { aeskw, cbc, gcm, unsafe } from '@noble/ciphers/aes.js'
import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { dataError, operationError } from './errors.js'
import { ocbDecrypt, ocbEncrypt } from './ocb.js'
import { registerAlgorithm, type AlgorithmImplementation, type NormalizedAlgorithm, type ShimKeyFormat } from './registry.js'
import { exportSecret, randomBytes, secretFrom, secretRecord, usagesFor } from './secret.js'

const failed = (cause?: unknown): DOMException => operationError('The operation failed for an operation-specific reason', cause)

interface Kind {
  readonly name: string
  readonly formats: readonly ShimKeyFormat[]
  readonly usages: readonly KeyUsage[]
  readonly usageKind: string
  readonly lengths: readonly number[]
  readonly jwkAlg: (bits: number) => string
  /** Whether `CryptoKey.algorithm` has a `length`. */
  readonly sized: boolean
  readonly run: (decrypt: boolean, algorithm: NormalizedAlgorithm, key: Uint8Array, data: Uint8Array) => Uint8Array
}

function implementation (kind: Kind): AlgorithmImplementation {
  const check = (bytes: number): void => { if (!kind.lengths.includes(bytes * 8)) throw dataError('Invalid key length') }
  const described = (bits: number): NormalizedAlgorithm => kind.sized ? { name: kind.name, length: bits } : { name: kind.name }
  const run = (decrypt: boolean, algorithm: NormalizedAlgorithm, key: Uint8Array, data: Uint8Array): Uint8Array => {
    try {
      return kind.run(decrypt, algorithm, key, data)
    } catch (cause) {
      throw cause instanceof DOMException ? cause : failed(cause)
    }
  }
  const out: AlgorithmImplementation = {
    generateKey: (algorithm, extractable, usages) => {
      const checked = usagesFor(usages, kind.usages, kind.usageKind)
      const bits = (algorithm.length as number | undefined) ?? (kind.lengths[0] as number)
      return secretRecord(described(bits), extractable, checked, randomBytes(bits / 8))
    },
    importKey: (format, keyData, _algorithm, extractable, usages) => {
      const checked = usagesFor(usages, kind.usages, kind.usageKind)
      const alg = (bytes: number): string | undefined => kind.lengths.includes(bytes * 8) ? kind.jwkAlg(bytes * 8) : undefined
      const bytes = secretFrom({ name: kind.name, formats: kind.formats, use: 'enc', alg }, format, keyData, extractable, usages)
      check(bytes.length)
      return secretRecord(described(bytes.length * 8), extractable, checked, new Uint8Array(bytes))
    },
    exportKey: (format, key) => exportSecret(key, format, kind.formats, kind.jwkAlg((key.material as Uint8Array).length * 8)),
    keyLength: (algorithm) => (algorithm.length as number | undefined) ?? (kind.lengths[0] as number)
  }
  if (kind.name !== 'AES-KW') {
    out.encrypt = (algorithm, key, data) => run(false, algorithm, key.material as Uint8Array, data)
    out.decrypt = (algorithm, key, data) => run(true, algorithm, key.material as Uint8Array, data)
  }
  return out
}

const EMPTY = new Uint8Array(0)
const aadOf = (algorithm: NormalizedAlgorithm): Uint8Array => (algorithm.additionalData as Uint8Array | undefined) ?? EMPTY
const tagOf = (algorithm: NormalizedAlgorithm): number => ((algorithm.tagLength as number | undefined) ?? 128) / 8
const needTag = (data: Uint8Array, tag: number): void => { if (data.length < tag) throw operationError('The provided data is too small.') }

const AEAD_USAGES: readonly KeyUsage[] = ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey']
const AES_LENGTHS = [128, 192, 256]

registerAlgorithm('ChaCha20-Poly1305', implementation({
  name: 'ChaCha20-Poly1305',
  formats: ['raw-secret'],
  usages: AEAD_USAGES,
  usageKind: 'a ChaCha20-Poly1305',
  lengths: [256],
  jwkAlg: () => 'C20P',
  sized: false,
  run: (decrypt, algorithm, key, data) => {
    const cipher = chacha20poly1305(key, algorithm.iv as Uint8Array, aadOf(algorithm))
    if (!decrypt) return cipher.encrypt(data)
    needTag(data, 16)
    return cipher.decrypt(data)
  }
}))

registerAlgorithm('AES-OCB', implementation({
  name: 'AES-OCB',
  formats: ['raw-secret'],
  usages: AEAD_USAGES,
  usageKind: 'an AES',
  lengths: AES_LENGTHS,
  jwkAlg: (bits) => `A${bits}OCB`,
  sized: true,
  run: (decrypt, algorithm, key, data) => {
    const iv = algorithm.iv as Uint8Array
    const tag = tagOf(algorithm)
    if (iv.length === 0) throw failed()
    if (!decrypt) return ocbEncrypt(key, iv, data, aadOf(algorithm), tag)
    needTag(data, tag)
    const out = ocbDecrypt(key, iv, data, aadOf(algorithm), tag)
    if (out === undefined) throw failed()
    return out
  }
}))

/** GCM with a tag of any of Node's lengths: the package's has 16 bytes, so a shorter one is checked by hand. */
function gcmRun (decrypt: boolean, algorithm: NormalizedAlgorithm, key: Uint8Array, data: Uint8Array): Uint8Array {
  const iv = algorithm.iv as Uint8Array
  const tag = tagOf(algorithm)
  const aad = aadOf(algorithm)
  if (!decrypt) return gcm(key, iv, aad).encrypt(data).slice(0, data.length + tag)
  needTag(data, tag)
  const body = data.subarray(0, data.length - tag)
  // The keystream is what encrypting zeros gives; the whole tag is what encrypting the plaintext again gives.
  const plain = gcm(key, iv, aad).encrypt(new Uint8Array(body.length)).slice(0, body.length)
  for (let at = 0; at < plain.length; at++) plain[at] = (plain[at] as number) ^ (body[at] as number)
  const expected = gcm(key, iv, aad).encrypt(plain).subarray(body.length, body.length + tag)
  let difference = 0
  for (let at = 0; at < tag; at++) difference |= (expected[at] as number) ^ (data[body.length + at] as number)
  if (difference !== 0) throw failed()
  return plain
}

/** CTR whose counter is the low `algorithm.length` bits of the block, as Web Crypto's. */
function ctrRun (_decrypt: boolean, algorithm: NormalizedAlgorithm, key: Uint8Array, data: Uint8Array): Uint8Array {
  const bits = algorithm.length as number
  const blocks = Math.ceil(data.length / 16)
  if (bits < 53 && blocks > 2 ** bits) throw failed()
  const schedule = unsafe.expandKeyLE(key)
  const counter = new Uint8Array(algorithm.counter as Uint8Array)
  const out = new Uint8Array(data)
  for (let block = 0; block < blocks; block++) {
    const stream = unsafe.encryptBlock(schedule, new Uint8Array(counter))
    for (let at = block * 16; at < Math.min(out.length, (block + 1) * 16); at++) out[at] = (out[at] as number) ^ (stream[at - block * 16] as number)
    let left = bits
    for (let index = 15; left > 0; index--, left -= 8) {
      const mask = left >= 8 ? 0xff : (1 << left) - 1
      const next = ((counter[index] as number) & mask) + 1
      counter[index] = ((counter[index] as number) & ~mask) | (next & mask)
      if (next <= mask) break
    }
  }
  return out
}

const wrapOnly: readonly KeyUsage[] = ['wrapKey', 'unwrapKey']

/** AES-192 under each name the platform has for the other two lengths. */
export const AES_192: Readonly<Record<string, AlgorithmImplementation>> = Object.fromEntries(([
  ['AES-GCM', 'GCM', gcmRun],
  ['AES-CBC', 'CBC', (decrypt: boolean, algorithm: NormalizedAlgorithm, key: Uint8Array, data: Uint8Array) => {
    const cipher = cbc(key, algorithm.iv as Uint8Array)
    return decrypt ? cipher.decrypt(data) : cipher.encrypt(data)
  }],
  ['AES-CTR', 'CTR', ctrRun],
  ['AES-KW', 'KW', (decrypt: boolean, _algorithm: NormalizedAlgorithm, key: Uint8Array, data: Uint8Array) => decrypt ? aeskw(key).decrypt(data) : aeskw(key).encrypt(data)]
] as const).map(([name, mode, run]) => [name, implementation({
  name,
  formats: ['raw', 'raw-secret'],
  usages: name === 'AES-KW' ? wrapOnly : AEAD_USAGES,
  usageKind: 'an AES',
  lengths: AES_LENGTHS,
  jwkAlg: (bits) => `A${bits}${mode}`,
  sized: true,
  run
})]))

/** AES-KW wraps and unwraps only, so it is no `encrypt`. */
export function wrapAesKw (decrypt: boolean, key: Uint8Array, data: Uint8Array): Uint8Array {
  try {
    return decrypt ? aeskw(key).decrypt(data) : aeskw(key).encrypt(data)
  } catch (cause) {
    throw failed(cause)
  }
}
