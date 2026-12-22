// `createCipheriv` and `createDecipheriv` for the ciphers crypto-cipher-engines.ts runs, as Node 24.11.1's
// lib/internal/crypto/cipher.js (MIT) takes their arguments: a `Transform` stream with `update`, `final`, `setAAD` and
// the tag calls, with Node's errors in Node's order. Every other cipher name stays `crypto-browserify`'s.

import { Buffer } from 'buffer'
import { StringDecoder } from 'string_decoder'
import { Transform, type TransformOptions } from 'stream'
import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { isAnyArrayBuffer } from './brand-checks.js'
import { bytesOf, isEncodingName, unknownEncoding } from './crypto-bytes.js'
import { cannotUpdate, ccmEngine, chacha20Engine, chacha20Poly1305Engine, ocbEngine, wrapEngine, type Engine } from './crypto-cipher-engines.js'
import { invalidValue, isCryptoKey, isKeyObject, secretKeyBytes, KeyObject } from './crypto-key-object.js'

type Kind = 'chacha20' | 'chacha20-poly1305' | 'ccm' | 'ocb' | 'wrap' | 'wrap-pad'

export interface OwnCipher {
  readonly kind: Kind
  readonly keyLength: number
}

/** Every name this file takes, in lower case: OpenSSL's names and aliases for each. */
export const OWN_CIPHERS = new Map<string, OwnCipher>([
  ['chacha20', { kind: 'chacha20', keyLength: 32 }],
  ['chacha20-poly1305', { kind: 'chacha20-poly1305', keyLength: 32 }]
])
for (const bits of [128, 192, 256]) {
  const keyLength = bits / 8
  for (const name of [`aes-${bits}-ccm`, `id-aes${bits}-ccm`]) OWN_CIPHERS.set(name, { kind: 'ccm', keyLength })
  OWN_CIPHERS.set(`aes-${bits}-ocb`, { kind: 'ocb', keyLength })
  for (const stem of [`aes${bits}`, `aes-${bits}`, `id-aes${bits}`]) {
    OWN_CIPHERS.set(`${stem}-wrap`, { kind: 'wrap', keyLength })
    OWN_CIPHERS.set(`${stem}-wrap-pad`, { kind: 'wrap-pad', keyLength })
  }
}

/**
 * `crypto.getCiphers()`: of the names Node 24.11.1 lists, those `createCipheriv` takes here, in Node's order. `des-cbc`
 * and `des-ecb`, which `crypto-browserify` also takes and Node does not, are not listed.
 */
const SERVED = [
  'aes-128-cbc', 'aes-128-ccm', 'aes-128-cfb', 'aes-128-cfb1', 'aes-128-cfb8', 'aes-128-ctr', 'aes-128-ecb', 'aes-128-gcm', 'aes-128-ocb',
  'aes-128-ofb', 'aes-192-cbc', 'aes-192-ccm', 'aes-192-cfb', 'aes-192-cfb1', 'aes-192-cfb8', 'aes-192-ctr', 'aes-192-ecb', 'aes-192-gcm',
  'aes-192-ocb', 'aes-192-ofb', 'aes-256-cbc', 'aes-256-ccm', 'aes-256-cfb', 'aes-256-cfb1', 'aes-256-cfb8', 'aes-256-ctr', 'aes-256-ecb',
  'aes-256-gcm', 'aes-256-ocb', 'aes-256-ofb', 'aes128', 'aes128-wrap', 'aes128-wrap-pad', 'aes192', 'aes192-wrap', 'aes192-wrap-pad', 'aes256',
  'aes256-wrap', 'aes256-wrap-pad', 'chacha20', 'chacha20-poly1305', 'des-ede', 'des-ede-cbc', 'des-ede3', 'des-ede3-cbc', 'des3', 'id-aes128-CCM',
  'id-aes128-GCM', 'id-aes128-wrap', 'id-aes128-wrap-pad', 'id-aes192-CCM', 'id-aes192-GCM', 'id-aes192-wrap', 'id-aes192-wrap-pad', 'id-aes256-CCM',
  'id-aes256-GCM', 'id-aes256-wrap', 'id-aes256-wrap-pad'
]

export function getCiphers (): string[] {
  return SERVED.slice()
}

/** OpenSSL's other name for AES-GCM, which `crypto-browserify` does not know. */
export function cipherAlias (algorithm: string): string {
  return algorithm.replace(/^id-aes(128|192|256)-gcm$/i, 'aes-$1-gcm')
}

const KEY_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey'
const BYTES_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView'

const invalidState = (operation?: string): Error =>
  codedError(Error, 'ERR_CRYPTO_INVALID_STATE', operation === undefined ? 'Invalid state' : `Invalid state for operation ${operation}`)
const invalidTag = (message: string): TypeError => codedError(TypeError, 'ERR_CRYPTO_INVALID_AUTH_TAG', message)

/** Node's `getUIntOption`: a number that is an unsigned 32-bit integer, or nothing. */
function uintOption (options: unknown, name: string): number | undefined {
  const value = (options as Record<string, unknown> | null | undefined)?.[name]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || value >>> 0 !== value) throw invalidValue(`options.${name}`, value)
  return value
}

/** Node's `getArrayBufferOrView`: bytes, or a string read in `encoding`. */
function argumentBytes (value: unknown, name: string, encoding: unknown): Uint8Array {
  if (typeof value === 'string') {
    if (encoding !== undefined && encoding !== null && encoding !== '' && encoding !== 'buffer' && !isEncodingName(encoding)) throw unknownEncoding(encoding)
    return bytesOf(value, name, encoding ?? undefined)
  }
  if (!ArrayBuffer.isView(value) && !isAnyArrayBuffer(value)) throw invalidArgType(name, BYTES_TYPES, value)
  return bytesOf(value, name)
}

function keyBytes (key: unknown, encoding: unknown): Uint8Array {
  const object = isCryptoKey(key) ? KeyObject.from(key) : key
  if (isKeyObject(object)) {
    if (object.type !== 'secret') throw codedError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${object.type}, expected secret.`)
    return secretKeyBytes(object)
  }
  if (typeof key !== 'string' && !ArrayBuffer.isView(key) && !isAnyArrayBuffer(key)) throw invalidArgType('key', KEY_TYPES, key)
  return argumentBytes(key, 'key', encoding)
}

/** The tag length an authenticated mode works with, `undefined` for a mode with none, checked as Node checks it. */
function tagLengthFor (cipher: OwnCipher, name: string, given: number | undefined): number | undefined {
  const { kind } = cipher
  if (kind !== 'chacha20-poly1305' && kind !== 'ccm' && kind !== 'ocb') return undefined
  if (given === undefined) {
    if (kind === 'chacha20-poly1305') return undefined
    throw invalidTag(`authTagLength required for ${name}`)
  }
  const fits = kind === 'ccm'
    ? given >= 4 && given <= 16 && given % 2 === 0
    : given <= 16 && (kind === 'ocb' || given >= 1)
  if (!fits) throw invalidTag(`Invalid authentication tag length: ${String(given)}`)
  return given
}

function validIv (kind: Kind, iv: Uint8Array): boolean {
  switch (kind) {
    case 'chacha20': return iv.length === 16
    case 'chacha20-poly1305': return iv.length === 12
    case 'ccm': return iv.length >= 7 && iv.length <= 13
    case 'ocb': return iv.length >= 1 && iv.length <= 15
    case 'wrap': return iv.length === 8
    case 'wrap-pad': return iv.length === 4
  }
}

function engineFor (kind: Kind, key: Uint8Array, iv: Uint8Array, tagLength: number, decrypting: boolean): Engine {
  switch (kind) {
    case 'chacha20': return chacha20Engine(key, iv)
    case 'chacha20-poly1305': return chacha20Poly1305Engine(key, iv, tagLength, decrypting)
    case 'ccm': return ccmEngine(key, iv, tagLength, decrypting)
    case 'ocb': return ocbEngine(key, iv, tagLength, decrypting)
    case 'wrap': return wrapEngine(key, iv, false, decrypting)
    case 'wrap-pad': return wrapEngine(key, iv, true, decrypting)
  }
}

class CipherStream extends Transform {
  private engine: Engine | undefined
  private decoder: { encoding: string, decoder: StringDecoder } | undefined
  private tag: Uint8Array | undefined
  private tagGiven = false

  constructor (engine: Engine, private readonly tagLength: number | undefined, options: TransformOptions | undefined) {
    super(options)
    this.engine = engine
  }

  override _transform (chunk: unknown, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.push(Buffer.from(this.run(chunk, encoding)))
    callback()
  }

  override _flush (callback: (error?: Error | null) => void): void {
    try {
      this.push(this.final() as Buffer)
      callback()
    } catch (error) {
      callback(error as Error)
    }
  }

  private run (data: unknown, encoding: unknown): Uint8Array {
    if (typeof data === 'string') {
      if (data.length % 2 !== 0 && typeof encoding === 'string' && encoding.toLowerCase() === 'hex') {
        throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'encoding' is invalid for data of length ${String(data.length)}. Received '${encoding}'`)
      }
    } else if (!ArrayBuffer.isView(data)) {
      throw invalidArgType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
    }
    if (this.engine === undefined) throw cannotUpdate()
    return this.engine.update(bytesOf(data, 'data', isEncodingName(encoding) ? encoding : undefined))
  }

  /** `bytes` as `encoding` asks for them, a string built over the calls as Node's `StringDecoder` builds it. */
  private encode (bytes: Uint8Array, encoding: unknown, last: boolean): Buffer | string {
    const buffer = Buffer.from(bytes)
    if (!encoding || encoding === 'buffer') return buffer
    if (!isEncodingName(encoding)) throw unknownEncoding(encoding)
    const name = String(encoding).toLowerCase().replace(/^utf-?16le$|^ucs-?2$/, 'utf16le').replace(/^utf-8$/, 'utf8').replace(/^binary$/, 'latin1')
    this.decoder ??= { encoding: name, decoder: new StringDecoder(name as BufferEncoding) }
    if (this.decoder.encoding !== name) throw codedError(Error, 'ERR_INTERNAL_ASSERTION', 'Cannot change encoding')
    return last ? this.decoder.decoder.end(buffer) : this.decoder.decoder.write(buffer)
  }

  update (data: unknown, inputEncoding?: unknown, outputEncoding?: unknown): Buffer | string {
    return this.encode(this.run(data, inputEncoding), outputEncoding, false)
  }

  final (outputEncoding?: unknown): Buffer | string {
    const { engine } = this
    if (engine === undefined) throw invalidState()
    this.engine = undefined
    const bytes = engine.final()
    this.tag = engine.getAuthTag?.()
    return this.encode(bytes, outputEncoding, true)
  }

  setAutoPadding (): this {
    return this
  }

  setAAD (buffer: unknown, options?: { plaintextLength?: number, encoding?: string }): this {
    const bytes = argumentBytes(buffer, 'aadbuf', options?.encoding)
    const plaintextLength = uintOption(options, 'plaintextLength')
    if (this.engine?.setAAD === undefined) throw invalidState('setAAD')
    this.engine.setAAD(bytes, plaintextLength)
    return this
  }

  /** The tag of an encryption, once `final` has run. */
  protected takenTag (): Buffer {
    if (this.tag === undefined) throw invalidState('getAuthTag')
    return Buffer.from(this.tag)
  }

  protected giveTag (tag: unknown, encoding: unknown): this {
    const bytes = argumentBytes(tag, 'buffer', encoding)
    if (this.engine?.setAuthTag === undefined || this.tagGiven) throw invalidState('setAuthTag')
    // With no `authTagLength`, ChaCha20-Poly1305 takes its whole tag only.
    if (bytes.length !== (this.tagLength ?? 16)) throw invalidTag(`Invalid authentication tag length: ${String(bytes.length)}`)
    this.tagGiven = true
    this.engine.setAuthTag(bytes.slice())
    return this
  }
}

export class Cipheriv extends CipherStream {
  getAuthTag (): Buffer {
    return this.takenTag()
  }
}

export class Decipheriv extends CipherStream {
  setAuthTag (tag: unknown, encoding?: unknown): this {
    return this.giveTag(tag, encoding)
  }
}

/** The stream for `cipher`, asked for as `name`, its arguments read in Node's order. */
export function ownCipher (cipher: OwnCipher, name: string, key: unknown, iv: unknown, options: unknown, decrypting: boolean): Cipheriv | Decipheriv {
  const encoding = (options as { encoding?: unknown } | null | undefined)?.encoding
  const secret = keyBytes(key, encoding)
  const vector = iv === null ? null : argumentBytes(iv, 'iv', encoding)
  const given = uintOption(options, 'authTagLength')
  if (vector === null || !validIv(cipher.kind, vector)) throw codedError(TypeError, 'ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector')
  const tagLength = tagLengthFor(cipher, name, given)
  if (secret.length !== cipher.keyLength) throw codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length')
  const engine = engineFor(cipher.kind, secret.slice(), vector.slice(), tagLength ?? 16, decrypting)
  // An authenticated encryption with no `authTagLength` makes the whole tag.
  return new (decrypting ? Decipheriv : Cipheriv)(engine, tagLength, options as TransformOptions | undefined)
}
