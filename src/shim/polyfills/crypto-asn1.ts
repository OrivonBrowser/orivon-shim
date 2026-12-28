// The DER and PEM the key formats of crypto-key-encoding.ts are made of: a reader that walks definite-length elements,
// writers for the few kinds a key uses, big-endian integers as `bigint`, and the base64 forms (PEM's, JWK's). Small
// and strict on purpose: a key file is a handful of nested sequences, so the element tree of a general ASN.1 library
// would be more code than the keys need, and `asn1.js` is a dependency of `crypto-browserify`, not one of this package.

import { Buffer } from 'buffer'

export const SEQUENCE = 0x30
export const INTEGER = 0x02
export const BIT_STRING = 0x03
export const OCTET_STRING = 0x04
export const NULL = 0x05
export const OBJECT_ID = 0x06

/** One element: its tag byte and its content octets (a constructed element's content is its children, back to back). */
export interface Asn1 { tag: number, content: Uint8Array }

/** The OpenSSL reasons a primitive element's content can fail with when `d2i` reads it. */
export type ContentReason =
  | 'invalid object encoding' | 'boolean is wrong length' | 'null is wrong length' | 'string too short' | 'invalid bit string bits left'
  | 'illegal zero content' | 'illegal padding' | 'bmpstring is wrong length' | 'universalstring is wrong length'
  | 'type not primitive' | 'type not constructed' | 'unexpected eoc'

/** Bytes that are not the DER this reader takes: a truncated element, an indefinite length, a tag past one byte, or content OpenSSL's `d2i` refuses (`reason` names why). */
export class DerError extends Error {
  constructor (message: string, readonly reason?: ContentReason) { super(message) }
}

const refuse = (reason: ContentReason): never => { throw new DerError(reason, reason) }

/** `c2i_ASN1_OBJECT`'s check: not empty, no sub-identifier padded with a leading 0x80, and the last byte ends one. */
const objectFault = (content: Uint8Array): ContentReason | undefined => {
  if (content.length === 0 || (content[content.length - 1]! & 0x80) !== 0) return 'invalid object encoding'
  for (let at = 0; at < content.length; at++) if (content[at] === 0x80 && (at === 0 || (content[at - 1]! & 0x80) === 0)) return 'invalid object encoding'
  return undefined
}

/** An element where the type is ANY (an AlgorithmIdentifier's parameter): OpenSSL takes any element but an end-of-contents marker, `00 00`. */
export function checkAny (node: Asn1 | undefined): void {
  if (node !== undefined && node.tag === 0 && node.content.length === 0) refuse('unexpected eoc')
}

/**
 * What `d2i` refuses in a universal element's content wherever it reads that element (an AlgorithmIdentifier's parameter
 * included, which is any type): the lengths of a BOOLEAN, a NULL and the wide strings, a padded or empty INTEGER, the
 * bits of a BIT STRING, an object identifier's shape, and a SEQUENCE or SET that is not constructed. Content of a
 * constructed element is not looked at: OpenSSL leaves a SEQUENCE and a SET in encoded form. `tag` is the element's tag
 * byte, or for a constructed string whose pieces were collected, its type with the constructed bit clear.
 */
export function contentReason (tag: number, content: Uint8Array): ContentReason | undefined {
  if ((tag & 0xc0) !== 0) return undefined
  const type = tag & 0x1f
  if ((tag & 0x20) !== 0) return type === 1 || type === 2 || type === 5 || type === 6 || type === 10 ? 'type not primitive' : undefined
  switch (type) {
    case 16: case 17: return 'type not constructed'
    case 1: return content.length !== 1 ? 'boolean is wrong length' : undefined
    case 5: return content.length !== 0 ? 'null is wrong length' : undefined
    case 6: return objectFault(content)
    case 3:
      if (content.length === 0) return 'string too short'
      return content[0]! > 7 ? 'invalid bit string bits left' : undefined
    case 2: case 10:
      if (content.length === 0) return 'illegal zero content'
      return content.length > 1 && ((content[0] === 0 && (content[1]! & 0x80) === 0) || (content[0] === 0xff && (content[1]! & 0x80) !== 0)) ? 'illegal padding' : undefined
    case 30: return content.length % 2 !== 0 ? 'bmpstring is wrong length' : undefined
    case 28: return content.length % 4 !== 0 ? 'universalstring is wrong length' : undefined
    default: return undefined
  }
}

function checkContent (tag: number, content: Uint8Array): void {
  const reason = contentReason(tag, content)
  if (reason !== undefined) refuse(reason)
}

/** The element at `at`, and where the next one starts. A universal element whose content `d2i` refuses is a `DerError` with its reason. */
export function readAsn1 (bytes: Uint8Array, at = 0): { node: Asn1, end: number } {
  if (at + 2 > bytes.length) throw new DerError('truncated')
  const tag = bytes[at]!
  if ((tag & 0x1f) === 0x1f) throw new DerError('high tag number')
  let length = bytes[at + 1]!
  let start = at + 2
  if (length >= 0x80) {
    const count = length & 0x7f
    if (count === 0 || count > 4 || start + count > bytes.length) throw new DerError('bad length')
    length = 0
    for (let i = 0; i < count; i++) length = length * 256 + bytes[start + i]!
    start += count
  }
  if (start + length > bytes.length) throw new DerError('truncated')
  const content = bytes.subarray(start, start + length)
  checkContent(tag, content)
  return { node: { tag, content }, end: start + length }
}

/** The one element `bytes` is made of, with nothing after it. */
export function parseAsn1 (bytes: Uint8Array): Asn1 {
  const { node, end } = readAsn1(bytes)
  if (end !== bytes.length) throw new DerError('trailing data')
  return node
}

/** The elements inside a constructed element. */
export function childrenOf (node: Asn1): Asn1[] {
  const out: Asn1[] = []
  let at = 0
  while (at < node.content.length) {
    const { node: child, end } = readAsn1(node.content, at)
    out.push(child)
    at = end
  }
  return out
}

export const hasTag = (node: Asn1 | undefined, tag: number): node is Asn1 => node !== undefined && node.tag === tag

/** The big-endian integer `bytes` hold. Read through its hex text, which `BigInt` parses in time linear in the length: shifting a byte in at a time costs the square of it, and a key's numbers come from the caller. */
export function bytesToBigInt (bytes: Uint8Array): bigint {
  return bytes.length === 0 ? 0n : BigInt(`0x${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex')}`)
}

/** `value` big-endian, in `length` bytes when given (left-padded with zeros), else in as few as hold it (one for zero). */
export function bigIntToBytes (value: bigint, length?: number): Uint8Array {
  let hex = value.toString(16)
  if (hex.length % 2 === 1) hex = `0${hex}`
  if (length !== undefined) hex = hex.padStart(length * 2, '0')
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

export const asBigInt = (node: Asn1): bigint => bytesToBigInt(node.content)

/** The integer the low seven bits of `bytes` hold, big-endian: through its binary text, for the reason `bytesToBigInt` gives. */
function sevenBitBigInt (bytes: Uint8Array): bigint {
  return BigInt(`0b${Array.from(bytes, (byte) => (byte & 0x7f).toString(2).padStart(7, '0')).join('')}`)
}

/** The dotted text of an object identifier, an arc of any size exact (past 2^53 it is a `bigint`); an encoding `c2i_ASN1_OBJECT` refuses is a `DerError`. */
export function objectIdOf (node: Asn1): string {
  const fault = objectFault(node.content)
  if (fault !== undefined) refuse(fault)
  const arcs: Array<number | bigint> = []
  let start = 0
  let small = 0
  node.content.forEach((byte, at) => {
    small = small * 128 + (byte & 0x7f)
    if ((byte & 0x80) !== 0) return
    // Six bytes of seven bits each fit a number; a longer arc is read whole.
    arcs.push(at - start < 6 ? small : sevenBitBigInt(node.content.subarray(start, at + 1)))
    start = at + 1
    small = 0
  })
  // The first sub-identifier carries two arcs: 0 and 1 take below 40, 2 takes the rest.
  const first = arcs.shift()!
  const head = first < 40 ? [0, first] : first < 80 ? [1, BigInt(first) - 40n] : [2, BigInt(first) - 80n]
  return [...head, ...arcs].join('.')
}

/** The bytes of a BIT STRING that ends on a byte boundary. */
export function bitStringBytes (node: Asn1): Uint8Array {
  if (node.content.length === 0 || node.content[0] !== 0) throw new DerError('bit string')
  return node.content.subarray(1)
}

export function concatBytes (...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

function lengthBytes (length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length)
  const bytes = bigIntToBytes(BigInt(length))
  return concatBytes(Uint8Array.of(0x80 | bytes.length), bytes)
}

export const element = (tag: number, content: Uint8Array): Uint8Array => concatBytes(Uint8Array.of(tag), lengthBytes(content.length), content)
export const sequence = (...items: Uint8Array[]): Uint8Array => element(SEQUENCE, concatBytes(...items))
export const octetString = (bytes: Uint8Array): Uint8Array => element(OCTET_STRING, bytes)
export const bitString = (bytes: Uint8Array): Uint8Array => element(BIT_STRING, concatBytes(Uint8Array.of(0), bytes))
export const nullValue = (): Uint8Array => element(NULL, new Uint8Array(0))
/** `[number]` EXPLICIT: the content is a whole element. */
export const explicit = (number: number, inner: Uint8Array): Uint8Array => element(0xa0 | number, inner)

/** A non-negative INTEGER: a leading zero byte where the top bit would make it read as negative. */
export function integer (value: bigint): Uint8Array {
  const bytes = bigIntToBytes(value)
  return element(INTEGER, (bytes[0]! & 0x80) !== 0 ? concatBytes(Uint8Array.of(0), bytes) : bytes)
}

export function objectId (oid: string): Uint8Array {
  const arcs = oid.split('.').map(Number)
  const out: number[] = [arcs[0]! * 40 + arcs[1]!]
  for (const arc of arcs.slice(2)) {
    const group = [arc & 0x7f]
    for (let rest = Math.floor(arc / 128); rest > 0; rest = Math.floor(rest / 128)) group.unshift((rest & 0x7f) | 0x80)
    out.push(...group)
  }
  return element(OBJECT_ID, Uint8Array.from(out))
}

export const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
export const fromBase64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'))
export const toBase64Url = (bytes: Uint8Array): string => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const fromBase64Url = (text: string): Uint8Array => fromBase64(text.replace(/-/g, '+').replace(/_/g, '/'))

/** One `-----BEGIN label-----` block: its RFC 1421 header lines (`Proc-Type`, `DEK-Info`) and the bytes of its body. */
export interface PemBlock { label: string, headers: Record<string, string>, body: Uint8Array }

const HEADER_NAME = /^[A-Za-z0-9-]+$/
const LINE_BREAK = /[\n\r\u2028\u2029]/

/**
 * The name and the trimmed value of a header line: a name of letters, digits and hyphens, a colon, blanks, and a value that holds no
 * line break (a blank that is one is skipped with the rest). Split at the first colon and trimmed by the engine's own scans: one
 * expression for the whole line takes time quadratic in a run of blanks that a lone carriage return follows.
 */
function headerOf (line: string): [name: string, value: string] | undefined {
  const colon = line.indexOf(':')
  if (colon <= 0 || !HEADER_NAME.test(line.slice(0, colon))) return undefined
  const value = line.slice(colon + 1).trimStart()
  return LINE_BREAK.test(value) ? undefined : [line.slice(0, colon), value.trimEnd()]
}

/** Every block in `text`, in order. A line of other text before or between blocks is skipped, as OpenSSL does. */
export function readPemBlocks (text: string): PemBlock[] {
  const lines = text.split(/\r?\n/)
  const blocks: PemBlock[] = []
  for (let i = 0; i < lines.length; i++) {
    const begin = /^-----BEGIN ([^-]+)-----\s*$/.exec(lines[i]!)
    if (begin === null) continue
    const label = begin[1]!
    const headers: Record<string, string> = {}
    const body: string[] = []
    let inHeaders = true
    let closed = false
    for (i++; i < lines.length; i++) {
      const line = lines[i]!
      if (line.trimEnd() === `-----END ${label}-----`) { closed = true; break }
      const header = inHeaders ? headerOf(line) : undefined
      if (header !== undefined) { headers[header[0]] = header[1]; continue }
      if (inHeaders && line.trim() === '') { inHeaders = false; continue }
      inHeaders = false
      body.push(line.trim())
    }
    if (closed) blocks.push({ label, headers, body: fromBase64(body.join('')) })
  }
  return blocks
}

/** A PEM block as OpenSSL writes one: lines of 64 characters and a closing newline. */
export function writePem (label: string, body: Uint8Array, headers: string[] = []): string {
  const base64 = toBase64(body)
  const lines = base64.match(/.{1,64}/g) ?? []
  const head = headers.length === 0 ? [] : [...headers, '']
  return `-----BEGIN ${label}-----\n${[...head, ...lines].join('\n')}\n-----END ${label}-----\n`
}
