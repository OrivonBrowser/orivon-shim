// An X.509 name (a certificate's subject or issuer, a directory name inside an alternative name): read from DER with the
// string checks OpenSSL makes, printed as `X509_NAME_print_ex` prints it in the two forms Node uses (one attribute a line
// for `subject` and `issuer`, RFC 2253 for a `DirName`), turned into the object `toLegacyObject` has, and compared by the
// canonical form `X509_NAME_cmp` uses.

import { Buffer } from 'buffer'
import { refuseShim } from '../errors.js'
import { objectIdOf } from './crypto-asn1.js'
import { CertificateFault, type Element, childrenWith, encodeElement, upperHex } from './crypto-x509-der.js'
import { isNamed, shortName } from './crypto-x509-oids.js'

/** One attribute: `CN=...`. `tag` is the string type it was written in. */
export interface Ava { oid: string, tag: number, content: Uint8Array }
/** The name as a list of relative distinguished names, each a list of attributes (more than one makes it multi-valued). */
export type Name = Ava[][]

const NUMERIC = 0x12
const PRINTABLE = 0x13
const TELETEX = 0x14
const IA5 = 0x16
const UNIVERSAL = 0x1c
const BMP = 0x1e
const UTF8 = 0x0c
const BIT_STRING = 0x03
const SEQUENCE = 0x30
const STRING_TAGS = new Set([NUMERIC, PRINTABLE, TELETEX, IA5, UNIVERSAL, BMP, UTF8, BIT_STRING, SEQUENCE])
const CANONICAL_TAGS = new Set([UTF8, BMP, UNIVERSAL, PRINTABLE, TELETEX, IA5])

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** The value of an attribute, the failures OpenSSL's decoder raises for a string whose bytes cannot be its type's. */
function checkString (tag: number, content: Uint8Array): void {
  if (tag === UTF8) {
    try { strictUtf8.decode(content) } catch { throw new CertificateFault('wrong tag') }
  } else if (tag === BMP) {
    if (content.length % 2 !== 0) throw new CertificateFault('wrong tag')
    for (let at = 0; at < content.length; at += 2) if ((content[at]! & 0xf8) === 0xd8) throw new CertificateFault('wrong tag')
  } else if (tag === UNIVERSAL) {
    if (content.length % 4 !== 0) throw new CertificateFault('wrong tag')
    for (let at = 0; at < content.length; at += 4) {
      const point = content[at]! * 2 ** 24 + (content[at + 1]! << 16) + (content[at + 2]! << 8) + content[at + 3]!
      if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) throw new CertificateFault('wrong tag')
    }
  }
}

function parseAva (element: Element): Ava {
  const [id, value, ...rest] = childrenWith(element, 0x30)
  if (id === undefined || value === undefined) throw new CertificateFault('field missing')
  if (id.tag !== 0x06 || !STRING_TAGS.has(value.tag)) throw new CertificateFault('wrong tag')
  if (rest.length > 0) throw new CertificateFault('sequence length mismatch')
  checkString(value.tag, value.content)
  return { oid: objectIdOf({ tag: id.tag, content: id.content }), tag: value.tag, content: value.content }
}

/** The name an element holds. */
export function parseName (element: Element | undefined): Name {
  return childrenWith(element, 0x30).map((rdn) => childrenWith(rdn, 0x31).map(parseAva))
}

// ---------------------------------------------------------------------------------------------------- text of a value

/** The UTF-8 bytes `ASN1_STRING_to_UTF8` gives: Latin-1 for the one-byte string types, characters for the wide ones. */
function utf8Bytes (ava: Ava): Uint8Array {
  const { tag, content } = ava
  if (tag === UTF8) return content
  if (tag === BMP) return Buffer.from(Buffer.from(content).swap16().toString('utf16le'), 'utf8')
  if (tag === UNIVERSAL) {
    let text = ''
    for (let at = 0; at < content.length; at += 4) text += String.fromCodePoint(content[at]! * 2 ** 24 + (content[at + 1]! << 16) + (content[at + 2]! << 8) + content[at + 3]!)
    return Buffer.from(text, 'utf8')
  }
  if (tag === BIT_STRING || tag === SEQUENCE) {
    throw refuseShim('crypto.X509Certificate', 'unimplemented', 'crypto.X509Certificate: a name holding a BIT STRING or a SEQUENCE as the value of an attribute, which OpenSSL cannot print either (Node 24.11.1 aborts the process).')
  }
  return Buffer.from(Buffer.from(content).toString('latin1'), 'utf8')
}

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString('utf8')

/** The value as a string, with no escaping: what `toLegacyObject` shows. */
export const plainValue = (ava: Ava): string => text(utf8Bytes(ava))

const BACKSLASH_ESCAPED = new Set([...'"+,;<>\\'].map((char) => char.charCodeAt(0)))

/**
 * The value as `do_print_ex` writes it with RFC 2253 escaping: a backslash before `"+,;<>\`, before a leading `#` or space
 * and before a trailing space, `\XX` for a control character where `controls` asks, every other byte as it is.
 */
function escapedValue (ava: Ava, controls: boolean): string {
  const bytes = utf8Bytes(ava)
  const out: number[] = []
  const last = bytes.length - 1
  bytes.forEach((byte, at) => {
    const first = at === 0 && last !== 0
    const end = at === last
    if (byte < 0x80 && (BACKSLASH_ESCAPED.has(byte) || (byte === 0x23 && first) || (byte === 0x20 && (first || end)))) {
      out.push(0x5c, byte)
    } else if (controls && (byte < 0x20 || byte === 0x7f)) {
      out.push(...Buffer.from(`\\${byte.toString(16).toUpperCase().padStart(2, '0')}`))
    } else {
      out.push(byte)
    }
  })
  return text(Uint8Array.from(out))
}

// ---------------------------------------------------------------------------------------------------- the two forms

/** `multiline`: one attribute a line, ` + ` within a multi-valued one, control characters as `\XX` (Node's `subject`). `rfc2253`: reversed, comma-separated, unknown attributes as a hex dump (a `DirName`). */
export function printName (name: Name, style: 'multiline' | 'rfc2253'): string {
  const entries = name.flatMap((rdn, set) => rdn.map((ava) => ({ set, ava })))
  if (style === 'rfc2253') entries.reverse()
  let out = ''
  entries.forEach(({ set, ava }, at) => {
    if (at > 0) out += entries[at - 1]!.set === set ? (style === 'multiline' ? ' + ' : '+') : (style === 'multiline' ? '\n' : ',')
    const named = isNamed(ava.oid)
    out += `${named ? shortName(ava.oid) : ava.oid}=`
    out += style === 'rfc2253' && !named ? `#${upperHex(encodeElement(ava.tag, ava.content))}` : escapedValue(ava, style === 'multiline')
  })
  return out
}

/** The attributes as an object by short name (dotted digits for an unnamed one), a repeated name making an array. */
export function nameObject (name: Name): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = Object.create(null) as Record<string, string | string[]>
  for (const ava of name.flat()) {
    const key = isNamed(ava.oid) ? shortName(ava.oid) : ava.oid
    const value = plainValue(ava)
    const present = out[key]
    // Appended in place: a certificate may repeat one attribute thousands of times.
    if (present === undefined) out[key] = value
    else if (Array.isArray(present)) present.push(value)
    else out[key] = [present, value]
  }
  return out
}

// ---------------------------------------------------------------------------------------------------- comparison

const isSpace = (byte: number): boolean => byte === 0x20 || (byte >= 0x09 && byte <= 0x0d)

/** What `X509_NAME_cmp` compares for a value: a string type it canonicalises is UTF-8, trimmed, with each run of spaces one space and ASCII lower-cased. */
function canonicalValue (ava: Ava): string {
  if (!CANONICAL_TAGS.has(ava.tag)) return `${ava.tag}:${Buffer.from(ava.content).toString('hex')}`
  const bytes = utf8Bytes(ava)
  let from = 0
  let to = bytes.length
  while (from < to && isSpace(bytes[from]!)) from++
  while (to > from && isSpace(bytes[to - 1]!)) to--
  const out: number[] = []
  for (let at = from; at < to; at++) {
    const byte = bytes[at]!
    if (byte >= 0x80) out.push(byte)
    else if (isSpace(byte)) { out.push(0x20); while (at + 1 < to && isSpace(bytes[at + 1]!)) at++ } else out.push(byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte)
  }
  return `${UTF8}:${Buffer.from(out).toString('hex')}`
}

const canonicalName = (name: Name): string[][] => name.map((rdn) => rdn.map((ava) => `${ava.oid}=${canonicalValue(ava)}`).sort())

/** `X509_NAME_cmp(a, b) === 0`. */
export function sameName (a: Name, b: Name): boolean {
  const left = canonicalName(a)
  const right = canonicalName(b)
  return left.length === right.length && left.every((rdn, at) => rdn.length === right[at]!.length && rdn.every((entry, index) => entry === right[at]![index]))
}
