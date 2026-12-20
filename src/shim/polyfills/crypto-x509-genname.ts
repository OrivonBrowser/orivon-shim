// The general names of an X.509 certificate as OpenSSL's template parser reads them (v3_genn.c): `GENERAL_NAMES`, a
// SEQUENCE OF `GENERAL_NAME`. The parser takes BER, not only DER: a name's string may be constructed (pieces collected, up
// to five levels deep), a length may be indefinite, the outer SEQUENCE need not be marked constructed, and every
// structure inside is checked as its template says (an otherName holds an object identifier and one `[0]` element, an
// ediPartyName a `[1]` directory string, a directory name one Name). This reads exactly those bytes and refuses the others, so
// what the page takes for the alternative names is what OpenSSL takes, and a certificate whose names OpenSSL cannot read
// is treated as it treats it. A form this reader cannot judge (an indefinite length or a constructed string inside a
// directory name) is `Undecided`, which its callers refuse by name and never answer from.

import { Buffer } from 'buffer'
import { DerError, contentReason, objectIdOf } from './crypto-asn1.js'
import { CertificateFault, type Fault, readElement } from './crypto-x509-der.js'
import { type Name, parseName } from './crypto-x509-name.js'

/** One element of any type, as an `ASN1_TYPE` holds it: the universal type number (or the whole tag byte of another class) and the content, a constructed string's pieces joined. */
export interface AnyValue { tag: number, content: Uint8Array }

export type GeneralName =
  | { kind: 'dns' | 'email' | 'uri' | 'ip', bytes: Uint8Array }
  | { kind: 'dir', name: Name }
  | { kind: 'rid', oid: string }
  | { kind: 'other', oid: string, value: AnyValue }
  | { kind: 'edi' | 'x400' }

/** A general name that OpenSSL reads and this reader cannot judge. */
export class Undecided extends Error {}

const MAX_STRING_NEST = 5
const MAX_NEST = 30
const UNIVERSAL = 0
const CONTEXT = 2

const fail = (reason: Fault = 'too long'): never => { throw new CertificateFault(reason) }

interface Head {
  /** The class of the tag: 0 universal, 1 application, 2 context, 3 private. */
  cls: number
  number: number
  constructed: boolean
  indefinite: boolean
  /** Where the content starts, and where it ends (`-1` for an indefinite length, whose end is found by reading it). */
  start: number
  end: number
}

/** `ASN1_get_object`: the header at `at`, whose content must lie before `limit`. */
function head (bytes: Uint8Array, at: number, limit: number): Head {
  if (at >= limit) return fail('too small')
  const first = bytes[at]!
  let position = at + 1
  let number = first & 0x1f
  if (number === 0x1f) {
    number = 0
    for (;;) {
      if (position >= limit) return fail()
      const byte = bytes[position++]!
      number = number * 128 + (byte & 0x7f)
      if (number > 2 ** 24) return fail()
      if ((byte & 0x80) === 0) break
    }
  }
  if (position >= limit) return fail()
  const first_length = bytes[position++]!
  let indefinite = false
  let length = 0
  if (first_length === 0x80) indefinite = true
  else if ((first_length & 0x80) !== 0) {
    let count = first_length & 0x7f
    if (position + count > limit) return fail()
    while (count > 0 && bytes[position] === 0) { position++; count-- }
    if (count > 8) return fail()
    for (; count > 0; count--) length = length * 256 + bytes[position++]!
  } else length = first_length
  const constructed = (first & 0x20) !== 0
  if (indefinite && !constructed) return fail()
  if (!indefinite && length > limit - position) return fail()
  return { cls: first >> 6, number, constructed, indefinite, start: position, end: indefinite ? -1 : position + length }
}

const isEndOfContents = (bytes: Uint8Array, at: number, limit: number): boolean => at + 2 <= limit && bytes[at] === 0 && bytes[at + 1] === 0

/** Where the element `h` ends: its own end, or after the marker that closes an indefinite one (`asn1_find_end`). */
function endOf (bytes: Uint8Array, h: Head, limit: number, depth = 0): number {
  if (!h.indefinite) return h.end
  if (depth > MAX_NEST) return fail('nested asn1 error')
  let at = h.start
  for (;;) {
    if (isEndOfContents(bytes, at, limit)) return at + 2
    const child = head(bytes, at, limit)
    at = child.indefinite ? endOf(bytes, child, limit, depth + 1) : child.end
  }
}

/** `asn1_collect`: the pieces of a constructed string, whatever their tags, joined; where the string ends. */
function collect (bytes: Uint8Array, h: Head, limit: number, depth: number, pieces: Uint8Array[]): number {
  let at = h.start
  const stop = h.indefinite ? limit : h.end
  for (;;) {
    if (h.indefinite) { if (isEndOfContents(bytes, at, limit)) return at + 2 } else if (at >= stop) return stop
    const piece = head(bytes, at, stop)
    if (piece.constructed) {
      if (depth >= MAX_STRING_NEST) return fail('nested asn1 error')
      at = collect(bytes, piece, stop, depth + 1, pieces)
    } else {
      pieces.push(bytes.subarray(piece.start, piece.end))
      at = piece.end
    }
  }
}

/** The content of a string element, primitive or constructed, and where it ends. */
function stringAt (bytes: Uint8Array, h: Head, limit: number): { content: Uint8Array, end: number } {
  if (!h.constructed) return { content: bytes.subarray(h.start, h.end), end: h.end }
  const pieces: Uint8Array[] = []
  const end = collect(bytes, h, limit, 0, pieces)
  return { content: pieces.length === 1 ? pieces[0]! : Buffer.concat(pieces), end }
}

const objectIdAt = (content: Uint8Array): string => {
  try { return objectIdOf({ tag: 0x06, content }) } catch (error) {
    if (error instanceof DerError) return fail(error.reason ?? 'invalid object encoding')
    throw error
  }
}

/** `ASN1_ANY`: one element of any type, held to what OpenSSL checks of the type it names; its value and where it ends. */
function anyAt (bytes: Uint8Array, at: number, limit: number): { value: AnyValue, end: number } {
  const h = head(bytes, at, limit)
  if (h.cls !== UNIVERSAL) {
    const end = endOf(bytes, h, limit)
    const content = bytes.subarray(h.start, h.indefinite ? end - 2 : end)
    return { value: { tag: (h.cls << 6) | (h.constructed ? 0x20 : 0) | Math.min(h.number, 0x1f), content }, end }
  }
  if (h.number === 0 && !h.indefinite && h.end === h.start) return fail('unexpected eoc')
  const type = h.number
  if (type > 30) {
    // A universal type number this reader has no name for is held undecoded, as OpenSSL holds one it has no type for.
    const end = endOf(bytes, h, limit)
    return { value: { tag: 0x1f, content: bytes.subarray(h.start, h.indefinite ? end - 2 : end) }, end }
  }
  if (type === 16 || type === 17) {
    if (!h.constructed) return fail('type not constructed')
    const end = endOf(bytes, h, limit)
    return { value: { tag: type, content: bytes.subarray(h.start, h.indefinite ? end - 2 : end) }, end }
  }
  if (h.constructed && (type === 1 || type === 2 || type === 5 || type === 6 || type === 10)) return fail('type not primitive')
  const { content, end } = stringAt(bytes, h, limit)
  const reason = contentReason(type, content)
  if (reason !== undefined) return fail(reason)
  return { value: { tag: type, content }, end }
}

/** An EXPLICIT wrapper: `read` reads what it holds from the wrapper's content, and the wrapper must end exactly there. */
function explicit (bytes: Uint8Array, h: Head, limit: number, read: (at: number, stop: number) => number): number {
  if (!h.constructed) return fail('wrong tag')
  const stop = h.indefinite ? limit : h.end
  const innerEnd = read(h.start, stop)
  if (h.indefinite) {
    if (!isEndOfContents(bytes, innerEnd, limit)) return fail('explicit length mismatch')
    return innerEnd + 2
  }
  if (innerEnd !== h.end) return fail('explicit length mismatch')
  return h.end
}

/** The fields of a structure the template calls a SEQUENCE: `read` reads them in order from the content, which must end where it stops. */
function structure (bytes: Uint8Array, h: Head, limit: number, read: (at: number, stop: number, more: (at: number) => boolean) => number): number {
  if (!h.constructed) return fail('type not constructed')
  const stop = h.indefinite ? limit : h.end
  const more = (at: number): boolean => h.indefinite ? !isEndOfContents(bytes, at, limit) : at < stop
  const readEnd = read(h.start, stop, more)
  if (h.indefinite) {
    if (!isEndOfContents(bytes, readEnd, limit)) return fail('sequence length mismatch')
    return readEnd + 2
  }
  if (readEnd !== h.end) return fail('sequence length mismatch')
  return h.end
}

/** The string types a DIRECTORYSTRING takes: printable, teletex, BMP, universal and UTF-8. */
const DIRECTORY_STRINGS = new Set([19, 20, 30, 28, 12])

function directoryStringAt (bytes: Uint8Array, at: number, limit: number): number {
  const h = head(bytes, at, limit)
  if (h.cls !== UNIVERSAL || !DIRECTORY_STRINGS.has(h.number)) return fail('wrong tag')
  const { content, end } = stringAt(bytes, h, limit)
  const reason = contentReason(h.number, content)
  if (reason !== undefined) return fail(reason)
  return end
}

/** Whether a Name is plain DER with each value a primitive string: the only form this build decodes. */
function plainName (bytes: Uint8Array, at: number, limit: number): boolean {
  try {
    const name = head(bytes, at, limit)
    if (name.indefinite) return false
    for (let rdnAt = name.start; rdnAt < name.end;) {
      const rdn = head(bytes, rdnAt, name.end)
      if (rdn.indefinite) return false
      for (let avaAt = rdn.start; avaAt < rdn.end;) {
        const ava = head(bytes, avaAt, rdn.end)
        if (ava.indefinite) return false
        for (let partAt = ava.start; partAt < ava.end;) {
          const part = head(bytes, partAt, ava.end)
          if (part.indefinite || (part.constructed && part.number !== 16 && part.cls === UNIVERSAL)) return false
          partAt = part.end
        }
        avaAt = ava.end
      }
      rdnAt = rdn.end
    }
    return true
  } catch (error) {
    if (error instanceof CertificateFault) return true
    throw error
  }
}

/** One `GENERAL_NAME` at `at`, and where it ends. */
function nameAt (bytes: Uint8Array, at: number, limit: number): { name: GeneralName, end: number } {
  const h = head(bytes, at, limit)
  if (h.cls !== CONTEXT) return fail('wrong tag')
  switch (h.number) {
    case 0: {
      let oid = ''
      let value: AnyValue | undefined
      const end = structure(bytes, h, limit, (from, stop) => {
        const id = head(bytes, from, stop)
        if (id.cls !== UNIVERSAL || id.number !== 6) return fail('wrong tag')
        if (id.constructed) return fail('type not primitive')
        oid = objectIdAt(bytes.subarray(id.start, id.end))
        const wrapper = head(bytes, id.end, stop)
        if (wrapper.cls !== CONTEXT || wrapper.number !== 0) return fail('wrong tag')
        return explicit(bytes, wrapper, stop, (innerAt, innerStop) => {
          const read = anyAt(bytes, innerAt, innerStop)
          value = read.value
          return read.end
        })
      })
      return { name: { kind: 'other', oid, value: value! }, end }
    }
    case 1: case 2: case 6: case 7: {
      const { content, end } = stringAt(bytes, h, limit)
      return { name: { kind: h.number === 1 ? 'email' : h.number === 2 ? 'dns' : h.number === 6 ? 'uri' : 'ip', bytes: content }, end }
    }
    case 8: {
      if (h.constructed) return fail('type not primitive')
      return { name: { kind: 'rid', oid: objectIdAt(bytes.subarray(h.start, h.end)) }, end: h.end }
    }
    case 3: {
      if (!h.constructed) return fail('type not constructed')
      return { name: { kind: 'x400' }, end: endOf(bytes, h, limit) }
    }
    case 4: {
      let name: Name | undefined
      const end = explicit(bytes, h, limit, (from, stop) => {
        const inner = head(bytes, from, stop)
        const innerEnd = endOf(bytes, inner, stop)
        if (!plainName(bytes, from, stop)) throw new Undecided('a directory name in BER')
        name = parseName(readElement(bytes.subarray(from, innerEnd)).element)
        return innerEnd
      })
      return { name: { kind: 'dir', name: name! }, end }
    }
    case 5: {
      const end = structure(bytes, h, limit, (from, stop, more) => {
        let position = from
        if (more(position)) {
          const assigner = head(bytes, position, stop)
          if (assigner.cls === CONTEXT && assigner.number === 0) position = explicit(bytes, assigner, stop, (innerAt, innerStop) => directoryStringAt(bytes, innerAt, innerStop))
        }
        if (!more(position)) return fail('field missing')
        const party = head(bytes, position, stop)
        if (party.cls !== CONTEXT || party.number !== 1) return fail('wrong tag')
        return explicit(bytes, party, stop, (innerAt, innerStop) => directoryStringAt(bytes, innerAt, innerStop))
      })
      return { name: { kind: 'edi' }, end }
    }
    default: return fail('wrong tag')
  }
}

/** The one `GENERAL_NAME` that `der` is exactly. */
export function parseGeneralNameBytes (der: Uint8Array): GeneralName {
  const { name, end } = nameAt(der, 0, der.length)
  if (end !== der.length) return fail('too long')
  return name
}

/** `GENERAL_NAMES`: the names of a SEQUENCE OF, whose constructed bit OpenSSL does not look at, and any bytes after it ignored. */
export function parseGeneralNames (content: Uint8Array): GeneralName[] {
  const h = head(content, 0, content.length)
  if (h.cls !== UNIVERSAL || h.number !== 16) return fail('wrong tag')
  const names: GeneralName[] = []
  const stop = h.indefinite ? content.length : h.end
  for (let at = h.start; h.indefinite ? !isEndOfContents(content, at, content.length) : at < stop;) {
    const read = nameAt(content, at, stop)
    names.push(read.name)
    at = read.end
  }
  return names
}
