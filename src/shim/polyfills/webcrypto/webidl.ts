// The argument converters of Node's Web Crypto (lib/internal/webidl.js and lib/internal/crypto/webidl.js of Node
// 24.11.1, MIT), so a wrong argument is refused with Node's error, code and message.
//
// Node's file says it is adapted from these sources:
// - https://github.com/jsdom/webidl-conversions
//   Copyright Domenic Denicola. Licensed under BSD-2-Clause License.
//   Original license at https://github.com/jsdom/webidl-conversions/blob/master/LICENSE.md.
// - https://github.com/denoland/deno
//   Copyright Deno authors. Licensed under MIT License.
//   Original license at https://github.com/denoland/deno/blob/main/LICENSE.md.

import { codedError } from '../../node-errors.js'
import { notSupportedError, operationError, invalidAccessError } from './errors.js'
import { keyFacts } from './keys.js'

export interface Where { readonly prefix?: string, readonly context?: string }

type Converter = (value: unknown, where: Where) => unknown
interface Member { readonly key: string, readonly convert: Converter, readonly required?: boolean, readonly check?: (value: never, dictionary: Record<string, unknown>) => void }

function failure (message: string, where: Where, code = 'ERR_INVALID_ARG_TYPE'): TypeError {
  const prefix = where.prefix === undefined ? '' : `${where.prefix}: `
  const context = where.context?.length === 0 ? '' : `${where.context ?? 'Value'} `
  return codedError(TypeError, code, `${prefix}${context}${message}`)
}

export function requiredArguments (given: number, required: number, prefix: string): void {
  if (given >= required) return
  throw failure(`${required} argument${required === 1 ? '' : 's'} required, but only ${given} present.`, { prefix, context: '' }, 'ERR_MISSING_ARGS')
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && (typeof value === 'object' || typeof value === 'function')

export function toDomString (value: unknown, where: Where): string {
  if (typeof value === 'symbol') throw failure('is a Symbol and cannot be converted to a string.', where)
  return String(value)
}

function toNumber (value: unknown, where: Where): number {
  if (typeof value === 'bigint') throw failure('is a BigInt and cannot be converted to a number.', where)
  if (typeof value === 'symbol') throw failure('is a Symbol and cannot be converted to a number.', where)
  return Number(value)
}

/** An integer of `bits` bits, refused outside its range. */
export const enforceRange = (bits: number): ((value: unknown, where: Where) => number) => (value, where) => {
  const number = toNumber(value, where)
  if (!Number.isFinite(number)) throw failure('is not a finite number.', where)
  const integer = Math.trunc(number)
  const upper = 2 ** bits - 1
  if (integer < 0 || integer > upper) throw failure(`is outside the expected range of 0 to ${upper}.`, where, 'ERR_OUT_OF_RANGE')
  return integer
}

/** An integer of `bits` bits, wrapped into its range, as `deriveBits` reads its length. */
export function wrapped (bits: number, value: unknown, where: Where): number {
  const number = toNumber(value, where)
  if (!Number.isFinite(number) || number === 0) return 0
  const integer = Math.trunc(number)
  const span = 2 ** bits
  return integer >= 0 && integer < span ? integer : integer % span
}

const isShared = (buffer: unknown): boolean => typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer
const isArrayBuffer = (value: unknown): value is ArrayBuffer => Object.prototype.toString.call(value) === '[object ArrayBuffer]'

export function bufferSource (value: unknown, where: Where): ArrayBuffer | ArrayBufferView {
  if (ArrayBuffer.isView(value)) {
    if (isShared(value.buffer)) throw failure('is a view on a SharedArrayBuffer, which is not allowed.', where)
    return value
  }
  if (!isArrayBuffer(value)) throw failure('is not instance of ArrayBuffer, Buffer, TypedArray, or DataView.', where)
  return value
}

/** The bytes of a BufferSource, copied. */
export function copyOf (value: ArrayBuffer | ArrayBufferView): Uint8Array<ArrayBuffer> {
  const view = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value)
  return new Uint8Array(view)
}

export function algorithmIdentifier (value: unknown, where: Where): string | object {
  return isObject(value) ? value : toDomString(value, where)
}

const enumeration = (name: string, values: readonly string[]): ((value: unknown, where: Where) => string) => (value, where) => {
  const text = String(value)
  if (!values.includes(text)) throw failure(`value '${text}' is not a valid enum value of type ${name}.`, where, 'ERR_INVALID_ARG_VALUE')
  return text
}

export const keyFormat = enumeration('KeyFormat', ['raw', 'raw-public', 'raw-seed', 'raw-secret', 'raw-private', 'pkcs8', 'spki', 'jwk'])
const keyUsage = enumeration('KeyUsage', ['encrypt', 'decrypt', 'sign', 'verify', 'deriveKey', 'deriveBits', 'wrapKey', 'unwrapKey', 'encapsulateBits', 'decapsulateBits', 'encapsulateKey', 'decapsulateKey'])

const sequence = <T>(item: (value: unknown, where: Where) => T) => (value: unknown, where: Where): T[] => {
  const iterator = isObject(value) ? (value as Record<symbol, unknown>)[Symbol.iterator] : undefined
  if (iterator === undefined) throw failure('can not be converted to sequence.', where)
  const out: T[] = []
  for (const element of value as unknown as Iterable<unknown>) out.push(item(element, { ...where, context: `${where.context}[${out.length}]` }))
  return out
}

export const keyUsages = sequence(keyUsage) as (value: unknown, where: Where) => KeyUsage[]

export function cryptoKey (value: unknown, where: Where): CryptoKey {
  if (typeof CryptoKey === 'undefined' || !(value instanceof CryptoKey)) throw failure('is not of type CryptoKey.', where)
  return value
}

function dictionary (name: string, members: readonly Member[]): (value: unknown, where: Where) => Record<string, unknown> {
  const sorted = [...members].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  return (value, where) => {
    if (value !== undefined && value !== null && !isObject(value)) throw failure('can not be converted to a dictionary', where)
    const source = (value ?? {}) as Record<string, unknown>
    const out: Record<string, unknown> = {}
    if ((value === undefined || value === null) && !members.some((member) => member.required === true)) return out
    for (const member of sorted) {
      const given = source[member.key]
      if (given !== undefined) {
        const context = `'${member.key}' of '${name}'${where.context === undefined ? '' : ` (${where.context})`}`
        const converted = member.convert(given, { ...where, context })
        member.check?.(converted as never, source)
        out[member.key] = converted
      } else if (member.required === true) {
        throw failure(`can not be converted to '${name}' because '${member.key}' is required in '${name}'.`, where, 'ERR_MISSING_OPTION')
      }
    }
    return out
  }
}

const nameMember: Member = { key: 'name', convert: toDomString, required: true }
const withName = (name: string, members: readonly Member[] = []): ((value: unknown, where: Where) => Record<string, unknown>) => dictionary(name, [nameMember, ...members])

function shaOnly (label: string): (value: unknown) => void {
  return (value) => {
    const refused = typeof value === 'string'
      ? !value.toLowerCase().startsWith('sha')
      : (value as { name?: string }).name?.toLowerCase?.().startsWith('sha') === false
    if (refused) throw notSupportedError(`Only SHA hashes are supported in ${label}`)
  }
}

const hashMember = (dictionaryName: string): Member => ({ key: 'hash', convert: algorithmIdentifier, check: shaOnly(dictionaryName), required: true })
const ulong = enforceRange(32)
const octet = enforceRange(8)

const aesLength = (value: number): void => {
  if (value !== 128 && value !== 192 && value !== 256) throw operationError('AES key length must be 128, 192, or 256 bits')
}
const exactly = (bytes: number, label: string) => (value: ArrayBuffer | ArrayBufferView): void => {
  if (value.byteLength !== bytes) throw operationError(`${label} must contain exactly ${bytes} bytes`)
}
const emptyOnly = (label: string) => (value: ArrayBuffer | ArrayBufferView): void => {
  if (value.byteLength > 0) throw notSupportedError(`Non zero-length ${label} is not supported.`)
}
const MAX_DATA = 2 ** 31 - 1
export function maxLength (value: ArrayBuffer | ArrayBufferView, label: string): void {
  if (value.byteLength > MAX_DATA) throw operationError(`${label} must be less than ${MAX_DATA + 1} bits`)
}
const macLength = (label: string, zero: (message: string) => DOMException) => (value: number): void => {
  if (value === 0) throw zero(`${label} cannot be 0`)
  if (value % 8 !== 0) throw notSupportedError(`Unsupported ${label}`)
}
const dataError = (message: string): DOMException => new DOMException(message, 'DataError')

const publicExponent = (value: unknown, where: Where): Uint8Array => {
  if (!ArrayBuffer.isView(value) || Object.prototype.toString.call(value) !== '[object Uint8Array]') throw failure('is not an Uint8Array object.', where)
  if (isShared(value.buffer)) throw failure('is a view on a SharedArrayBuffer, which is not allowed.', where)
  return value as Uint8Array
}
const namedCurve: Member = {
  key: 'namedCurve',
  convert: toDomString,
  required: true,
  check: (value: string) => { if (value !== 'P-256' && value !== 'P-384' && value !== 'P-521') throw notSupportedError('Unrecognized namedCurve') }
}
const rsaKeyGen: readonly Member[] = [
  { key: 'modulusLength', convert: ulong, required: true },
  { key: 'publicExponent', convert: publicExponent, required: true }
]
const aeadParams = withName('AeadParams', [
  {
    key: 'iv',
    convert: bufferSource,
    required: true,
    check: (value: ArrayBufferView, from) => {
      const name = String(from.name).toLowerCase()
      if (name === 'chacha20-poly1305') exactly(12, 'algorithm.iv')(value)
      else if (name === 'aes-gcm') maxLength(value, 'algorithm.iv')
      else if (name === 'aes-ocb' && value.byteLength > 15) throw operationError('AES-OCB algorithm.iv must be no more than 15 bytes')
    }
  },
  {
    key: 'tagLength',
    convert: octet,
    check: (value: number, from) => {
      const name = String(from.name).toLowerCase()
      if (name === 'chacha20-poly1305' && value !== 128) throw operationError(`${value} is not a valid ChaCha20-Poly1305 tag length`)
      if (name === 'aes-gcm' && ![32, 64, 96, 104, 112, 120, 128].includes(value)) throw operationError(`${value} is not a valid AES-GCM tag length`)
      if (name === 'aes-ocb' && ![64, 96, 128].includes(value)) throw operationError(`${value} is not a valid AES-OCB tag length`)
    }
  },
  { key: 'additionalData', convert: bufferSource, check: (value: ArrayBufferView) => { maxLength(value, 'algorithm.additionalData') } }
])

/** The dictionaries `normalizeAlgorithm` reads an algorithm's parameters through, by Node's names. */
export const dictionaries = {
  Algorithm: withName('Algorithm'),
  RsaHashedKeyGenParams: withName('RsaHashedKeyGenParams', [...rsaKeyGen, hashMember('RsaHashedKeyGenParams')]),
  RsaHashedImportParams: withName('RsaHashedImportParams', [hashMember('RsaHashedImportParams')]),
  EcKeyImportParams: withName('EcKeyImportParams', [namedCurve]),
  EcKeyGenParams: withName('EcKeyGenParams', [namedCurve]),
  AesKeyGenParams: withName('AesKeyGenParams', [{ key: 'length', convert: enforceRange(16), check: aesLength, required: true }]),
  AesDerivedKeyParams: withName('AesDerivedKeyParams', [{ key: 'length', convert: enforceRange(16), check: aesLength, required: true }]),
  RsaPssParams: withName('RsaPssParams', [{ key: 'saltLength', convert: ulong, required: true }]),
  RsaOaepParams: withName('RsaOaepParams', [{ key: 'label', convert: bufferSource }]),
  EcdsaParams: withName('EcdsaParams', [hashMember('EcdsaParams')]),
  HmacKeyGenParams: withName('HmacKeyGenParams', [hashMember('HmacKeyGenParams'), { key: 'length', convert: ulong, check: macLength('HmacKeyGenParams.length', operationError) }]),
  HmacImportParams: withName('HmacImportParams', [hashMember('HmacImportParams'), { key: 'length', convert: ulong, check: macLength('HmacImportParams.length', dataError) }]),
  KmacKeyGenParams: withName('KmacKeyGenParams', [{ key: 'length', convert: ulong, check: macLength('KmacKeyGenParams.length', operationError) }]),
  KmacImportParams: withName('KmacImportParams', [{ key: 'length', convert: ulong, check: macLength('KmacImportParams.length', dataError) }]),
  KmacParams: withName('KmacParams', [
    { key: 'length', convert: ulong, required: true, check: (value: number) => { if (value % 8 !== 0) throw notSupportedError('Unsupported KmacParams length') } },
    { key: 'customization', convert: bufferSource }
  ]),
  HkdfParams: withName('HkdfParams', [hashMember('HkdfParams'), { key: 'salt', convert: bufferSource, required: true }, { key: 'info', convert: bufferSource, required: true }]),
  CShakeParams: withName('CShakeParams', [
    { key: 'length', convert: ulong, required: true, check: (value: number) => { if (value % 8 !== 0) throw notSupportedError('Unsupported CShakeParams length') } },
    { key: 'functionName', convert: bufferSource, check: emptyOnly('CShakeParams.functionName') },
    { key: 'customization', convert: bufferSource, check: emptyOnly('CShakeParams.customization') }
  ]),
  Pbkdf2Params: withName('Pbkdf2Params', [
    hashMember('Pbkdf2Params'),
    { key: 'iterations', convert: ulong, required: true, check: (value: number) => { if (value === 0) throw operationError('iterations cannot be zero') } },
    { key: 'salt', convert: bufferSource, required: true }
  ]),
  AesCbcParams: withName('AesCbcParams', [{ key: 'iv', convert: bufferSource, required: true, check: exactly(16, 'algorithm.iv') }]),
  AesCtrParams: withName('AesCtrParams', [
    { key: 'counter', convert: bufferSource, required: true, check: exactly(16, 'algorithm.counter') },
    { key: 'length', convert: octet, required: true, check: (value: number) => { if (value === 0 || value > 128) throw operationError('AES-CTR algorithm.length must be between 1 and 128') } }
  ]),
  AeadParams: aeadParams,
  EcdhKeyDeriveParams: withName('EcdhKeyDeriveParams', [{
    key: 'public',
    convert: cryptoKey,
    required: true,
    check: (value: CryptoKey, from) => {
      const { type, algorithm } = keyFacts(value)
      if (type !== 'public') throw invalidAccessError('algorithm.public must be a public key')
      if (algorithm.name.toUpperCase() !== String(from.name).toUpperCase()) throw invalidAccessError('key algorithm mismatch')
    }
  }]),
  ContextParams: withName('ContextParams', [{ key: 'context', convert: bufferSource }]),
  Argon2Params: withName('Argon2Params', [
    { key: 'nonce', convert: bufferSource, required: true },
    { key: 'parallelism', convert: ulong, required: true, check: (value: number) => { if (value === 0 || value > 2 ** 24 - 1) throw operationError('parallelism must be > 0 and < 16777215') } },
    { key: 'memory', convert: ulong, required: true, check: (value: number, from) => { if (value < 8 * Number(from.parallelism)) throw operationError('memory must be at least 8 times the degree of parallelism') } },
    { key: 'passes', convert: ulong, required: true },
    { key: 'version', convert: octet, check: (value: number) => { if (value !== 0x13) throw operationError(`${value} is not a valid Argon2 version`) } },
    { key: 'secretValue', convert: bufferSource },
    { key: 'associatedData', convert: bufferSource }
  ])
}

export type DictionaryName = keyof typeof dictionaries

const domStrings = sequence(toDomString)
const otherPrimes = sequence(dictionary('RsaOtherPrimesInfo', ['r', 'd', 't'].map((key) => ({ key, convert: toDomString }))))

export const jsonWebKey = dictionary('JsonWebKey', [
  ...['kty', 'use', 'alg', 'crv', 'x', 'y', 'd', 'n', 'e', 'p', 'q', 'dp', 'dq', 'qi', 'pub', 'priv', 'k'].map((key) => ({ key, convert: toDomString })),
  { key: 'key_ops', convert: domStrings },
  { key: 'ext', convert: (value: unknown) => Boolean(value) },
  { key: 'oth', convert: otherPrimes }
]) as (value: unknown, where: Where) => JsonWebKey
