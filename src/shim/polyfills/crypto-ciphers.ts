// `createCipheriv`, `createDecipheriv`, their classes and `getCiphers`: Node 24.11.1's lib/internal/crypto/cipher.js (MIT)
// ported over the handle of crypto-cipher-handle.ts. The arguments are read in Node's order with Node's errors, and each
// instance is a `Transform` stream.

import { Buffer } from 'buffer'
import { StringDecoder } from 'string_decoder'
import { Transform, type TransformOptions } from 'stream'
import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { isAnyArrayBuffer } from './brand-checks.js'
import { bytesOf, isEncodingName, unknownEncoding } from './crypto-bytes.js'
import { invalidState } from './crypto-cipher-errors.js'
import { CipherHandle, UNSET } from './crypto-cipher-handle.js'
import { invalidValue, isCryptoKey, isKeyObject, secretKeyBytes, KeyObject } from './crypto-key-object.js'

/** Node 24.11.1's `crypto.getCiphers()`, every one of which `createCipheriv` takes here. */
const NAMES: readonly string[] = [
  ...['128', '192', '256'].flatMap((bits) => ['cbc', 'ccm', 'cfb', 'cfb1', 'cfb8', 'ctr', 'ecb', 'gcm', 'ocb', 'ofb'].map((mode) => `aes-${bits}-${mode}`)),
  ...['128', '256'].flatMap((bits) => [`aes-${bits}-cbc-hmac-sha1`, `aes-${bits}-cbc-hmac-sha256`, `aes-${bits}-xts`]),
  ...['128', '192', '256'].flatMap((bits) => [`aes${bits}`, `aes${bits}-wrap`, `aes${bits}-wrap-pad`, `id-aes${bits}-CCM`, `id-aes${bits}-GCM`, `id-aes${bits}-wrap`, `id-aes${bits}-wrap-pad`]),
  ...['128', '192', '256'].flatMap((bits) => [...['cbc', 'ccm', 'cfb', 'cfb1', 'cfb8', 'ctr', 'ecb', 'gcm', 'ofb'].map((mode) => `aria-${bits}-${mode}`), `aria${bits}`]),
  ...['128', '192', '256'].flatMap((bits) => [...['cbc', 'cfb', 'cfb1', 'cfb8', 'ctr', 'ecb', 'ofb'].map((mode) => `camellia-${bits}-${mode}`), `camellia${bits}`]),
  'chacha20', 'chacha20-poly1305',
  ...['', '-cbc', '-cfb', '-ecb', '-ofb'].map((mode) => `des-ede${mode}`),
  ...['', '-cbc', '-cfb', '-cfb1', '-cfb8', '-ecb', '-ofb'].map((mode) => `des-ede3${mode}`),
  'des3', 'des3-wrap', 'id-smime-alg-CMS3DESwrap',
  'sm4', ...['cbc', 'cfb', 'ctr', 'ecb', 'ofb'].map((mode) => `sm4-${mode}`)
]
/** Node's order: by name without regard to case. */
const SORTED = [...NAMES].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))

export function getCiphers (): string[] {
  return SORTED.slice()
}

const KEY_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey'
const BYTES_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView'

type Options = TransformOptions & { authTagLength?: unknown, encoding?: unknown, plaintextLength?: unknown }

/** Node's `getUIntOption`: an unsigned 32-bit integer, or -1 when there is none. */
function uintOption (options: unknown, name: string): number {
  const value = (options as Record<string, unknown> | null | undefined)?.[name]
  if (value === undefined || value === null) return UNSET
  if (typeof value !== 'number' || value >>> 0 !== value) throw invalidValue(`options.${name}`, value)
  return value
}

/** Node's `getStringOption`. */
function stringOption (options: unknown, name: string): string | undefined {
  const value = (options as Record<string, unknown> | null | undefined)?.[name]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw invalidArgType(`options.${name}`, 'of type string', value)
  return value
}

/** Node's `getArrayBufferOrView`: bytes, or a string read in `encoding`. */
function argumentBytes (value: unknown, name: string, encoding?: unknown): Uint8Array {
  if (typeof value === 'string') {
    const named = encoding === undefined || encoding === 'buffer' || encoding === '' ? 'utf8' : encoding
    if (!isEncodingName(named)) throw unknownEncoding(named)
    return bytesOf(value, name, named)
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

/** Node's `update` argument, as bytes. A string in an encoding Node has not is read as UTF-8. */
function updateBytes (data: unknown, encoding: unknown): Uint8Array {
  if (typeof data === 'string') {
    if (data.length % 2 !== 0 && typeof encoding === 'string' && encoding.toLowerCase() === 'hex') {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'encoding' is invalid for data of length ${String(data.length)}. Received '${encoding}'`)
    }
    return bytesOf(data, 'data', isEncodingName(encoding) ? encoding : 'utf8')
  }
  if (!ArrayBuffer.isView(data)) throw invalidArgType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
  return bytesOf(data, 'data')
}

class CipherStream extends Transform {
  private decoder: { encoding: string, decoder: StringDecoder } | undefined
  protected readonly handle: CipherHandle

  constructor (encrypt: boolean, cipher: unknown, key: unknown, iv: unknown, options: Options | undefined) {
    if (typeof cipher !== 'string') throw invalidArgType('cipher', 'of type string', cipher)
    const encoding = stringOption(options, 'encoding')
    const secret = keyBytes(key, encoding)
    const vector = iv === null ? null : argumentBytes(iv, 'iv')
    const handle = new CipherHandle(encrypt, cipher, secret, vector, uintOption(options, 'authTagLength'))
    super(options)
    this.handle = handle
  }

  override _transform (chunk: unknown, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.push(Buffer.from(this.handle.update(updateBytes(chunk, encoding))))
    callback()
  }

  override _flush (callback: (error?: Error | null) => void): void {
    try {
      this.push(Buffer.from(this.handle.final()))
    } catch (error) {
      callback(error as Error)
      return
    }
    callback()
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
    return this.encode(this.handle.update(updateBytes(data, inputEncoding)), outputEncoding, false)
  }

  final (outputEncoding?: unknown): Buffer | string {
    return this.encode(this.handle.final(), outputEncoding, true)
  }

  setAutoPadding (padding?: unknown): this {
    if (!this.handle.setAutoPadding(!!padding)) throw invalidState('setAutoPadding')
    return this
  }

  setAAD (buffer: unknown, options?: { plaintextLength?: number, encoding?: string }): this {
    const encoding = stringOption(options, 'encoding')
    const plaintextLength = uintOption(options, 'plaintextLength')
    if (!this.handle.setAAD(argumentBytes(buffer, 'aadbuf', encoding), plaintextLength)) throw invalidState('setAAD')
    return this
  }
}

class Encryption extends CipherStream {
  constructor (cipher: unknown, key: unknown, iv: unknown, options?: Options) { super(true, cipher, key, iv, options) }

  getAuthTag (): Buffer {
    const tag = this.handle.getAuthTag()
    if (tag === undefined) throw invalidState('getAuthTag')
    return Buffer.from(tag)
  }
}

class Decryption extends CipherStream {
  constructor (cipher: unknown, key: unknown, iv: unknown, options?: Options) { super(false, cipher, key, iv, options) }

  setAuthTag (tag: unknown, encoding?: unknown): this {
    if (!this.handle.setAuthTag(argumentBytes(tag, 'buffer', encoding))) throw invalidState('setAuthTag')
    return this
  }
}

/** Node's classes build an instance with `new` and without it. */
function callable<C extends new (...args: never[]) => object> (made: C, name: string): C & ((...args: ConstructorParameters<C>) => InstanceType<C>) {
  Object.defineProperty(made, 'name', { value: name, configurable: true })
  return new Proxy(made, { apply: (target, _self, args: never[]) => Reflect.construct(target, args) as object }) as C & ((...args: ConstructorParameters<C>) => InstanceType<C>)
}

export const Cipheriv = callable(Encryption, 'Cipheriv')
export const Decipheriv = callable(Decryption, 'Decipheriv')

export function createCipheriv (cipher: unknown, key: unknown, iv: unknown, options?: Options): Encryption {
  return new Cipheriv(cipher, key, iv, options)
}

export function createDecipheriv (cipher: unknown, key: unknown, iv: unknown, options?: Options): Decryption {
  return new Decipheriv(cipher, key, iv, options)
}

// A bundle that holds another function of the same name (`tls.getCiphers`) renames one of them; Node's names stand.
Object.defineProperty(getCiphers, 'name', { value: 'getCiphers', configurable: true })
Object.defineProperty(createCipheriv, 'name', { value: 'createCipheriv', configurable: true })
Object.defineProperty(createDecipheriv, 'name', { value: 'createDecipheriv', configurable: true })
