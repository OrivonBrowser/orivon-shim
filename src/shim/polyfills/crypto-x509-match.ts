// `X509Certificate#checkHost`, `checkEmail` and `checkIP`: OpenSSL's `X509_check_host`, `X509_check_email` and
// `X509_check_ip` over the alternative names and the common name of a certificate (v3_utl.c): the same patterns, the same
// wildcard rules, the same flags and the same fall-back to the subject only when no alternative name of the kind exists.

import { Buffer } from 'buffer'
import { type GeneralName } from './crypto-x509-names.js'
import { type Name, plainValue } from './crypto-x509-name.js'

export const CHECK_FLAGS = {
  alwaysCheckSubject: 0x1,
  noWildcards: 0x2,
  noPartialWildcards: 0x4,
  multiLabelWildcards: 0x8,
  singleLabelSubdomains: 0x10,
  neverCheckSubject: 0x20
} as const
/** OpenSSL's own flag for a name that starts with a dot: it matches any name below it. */
const DOT_SUBDOMAINS = 0x8000

type Equal = (pattern: Uint8Array, subject: Uint8Array, flags: number) => boolean

const lower = (byte: number): number => byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte
const DOT = 0x2e
const STAR = 0x2a

/** A subject that starts with a dot matches a longer pattern's suffix: the pattern loses its leading labels. */
function skipPrefix (pattern: Uint8Array, subject: Uint8Array, flags: number): Uint8Array {
  if ((flags & DOT_SUBDOMAINS) === 0) return pattern
  let at = 0
  while (pattern.length - at > subject.length && pattern[at] !== 0) {
    if ((flags & CHECK_FLAGS.singleLabelSubdomains) !== 0 && pattern[at] === DOT) break
    at++
  }
  return pattern.length - at === subject.length ? pattern.subarray(at) : pattern
}

const equalNoCase: Equal = (pattern, subject, flags) => {
  const shortened = skipPrefix(pattern, subject, flags)
  if (shortened.length !== subject.length) return false
  return shortened.every((byte, at) => byte !== 0 && lower(byte) === lower(subject[at]!))
}

const equalCase: Equal = (pattern, subject) => pattern.length === subject.length && pattern.every((byte, at) => byte === subject[at])

const equalEmail: Equal = (pattern, subject) => {
  if (pattern.length !== subject.length) return false
  let at = pattern.length
  while (at > 0) {
    at--
    if (pattern[at] === 0x40 || subject[at] === 0x40) {
      if (!equalNoCase(pattern.subarray(at), subject.subarray(at), 0)) return false
      break
    }
  }
  if (at === 0) at = pattern.length
  return pattern.subarray(0, at).every((byte, index) => byte === subject[index])
}

const isAlnum = (byte: number): boolean => (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a)

/** The position of the pattern's one legal `*`, or -1: at the start or end of the first label, which is not an IDNA label, with two dots at least after it. */
function validStar (pattern: Uint8Array, flags: number): number {
  const LABEL_START = 1
  const LABEL_HYPHEN = 2
  const LABEL_IDNA = 4
  let star = -1
  let state = LABEL_START
  let dots = 0
  for (let at = 0; at < pattern.length; at++) {
    const byte = pattern[at]!
    if (byte === STAR) {
      const atStart = (state & LABEL_START) !== 0
      const atEnd = at === pattern.length - 1 || pattern[at + 1] === DOT
      if (star !== -1 || (state & LABEL_IDNA) !== 0 || dots > 0) return -1
      if ((flags & CHECK_FLAGS.noPartialWildcards) !== 0 && (!atStart || !atEnd)) return -1
      if (!atStart && !atEnd) return -1
      star = at
      state &= ~LABEL_START
    } else if (isAlnum(byte)) {
      if ((state & LABEL_START) !== 0 && pattern.length - at >= 4 && Buffer.from(pattern.subarray(at, at + 4)).toString('latin1').toLowerCase() === 'xn--') state |= LABEL_IDNA
      state &= ~(LABEL_HYPHEN | LABEL_START)
    } else if (byte === DOT) {
      if ((state & (LABEL_HYPHEN | LABEL_START)) !== 0) return -1
      state = LABEL_START
      dots++
    } else if (byte === 0x2d) {
      if ((state & LABEL_START) !== 0) return -1
      state |= LABEL_HYPHEN
    } else {
      return -1
    }
  }
  return (state & (LABEL_START | LABEL_HYPHEN)) !== 0 || dots < 2 ? -1 : star
}

function wildcardMatch (prefix: Uint8Array, suffix: Uint8Array, subject: Uint8Array, flags: number): boolean {
  if (subject.length < prefix.length + suffix.length) return false
  if (!equalNoCase(prefix, subject.subarray(0, prefix.length), flags)) return false
  const start = prefix.length
  const end = subject.length - suffix.length
  if (!equalNoCase(subject.subarray(end), suffix, flags)) return false
  let allowMulti = false
  let allowIdna = false
  if (prefix.length === 0 && suffix[0] === DOT) {
    if (start === end) return false
    allowIdna = true
    if ((flags & CHECK_FLAGS.multiLabelWildcards) !== 0) allowMulti = true
  }
  if (!allowIdna && subject.length >= 4 && Buffer.from(subject.subarray(0, 4)).toString('latin1').toLowerCase() === 'xn--') return false
  if (end === start + 1 && subject[start] === STAR) return true
  for (let at = start; at < end; at++) {
    const byte = subject[at]!
    if (!(isAlnum(byte) || byte === 0x2d || (allowMulti && byte === DOT))) return false
  }
  return true
}

const equalWildcard: Equal = (pattern, subject, flags) => {
  const star = subject.length > 1 && subject[0] === DOT ? -1 : validStar(pattern, flags)
  if (star === -1) return equalNoCase(pattern, subject, flags)
  return wildcardMatch(pattern.subarray(0, star), pattern.subarray(star + 1), subject, flags)
}

// ---------------------------------------------------------------------------------------------------- the checks

/** What a check found: the matched name's bytes (the pattern as the certificate has it), `none`, that the name asked is not one, or that OpenSSL failed reading a name of the certificate (`failed`, as an SmtpUTF8Mailbox that is not UTF-8). */
export type Check = { found: Uint8Array } | 'none' | 'invalid' | 'failed'

export interface Identity {
  /** The `subjectAltName` extension's names where the certificate has exactly one that decodes. */
  alternativeNames: GeneralName[] | undefined
  subject: Name
}

const COMMON_NAME = '2.5.4.3'
const EMAIL_ADDRESS = '1.2.840.113549.1.9.1'
const SMTP_UTF8_MAILBOX = '1.3.6.1.5.5.7.8.9'

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })

/** What `ASN1_STRING_to_UTF8` makes of an IA5String: each byte a character of Latin-1, written in UTF-8. */
const latin1ToUtf8 = (bytes: Uint8Array): Uint8Array => Buffer.from(Buffer.from(bytes).toString('latin1'), 'utf8')

function run (identity: Identity, asked: Uint8Array, flags: number, kind: 'dns' | 'email' | 'ip'): Check {
  const equal = kind === 'email' ? equalEmail : kind === 'ip' ? equalCase : (flags & CHECK_FLAGS.noWildcards) !== 0 ? equalNoCase : equalWildcard
  if (kind === 'dns' && asked.length > 1 && asked[0] === DOT) flags |= DOT_SUBDOMAINS
  let present = false
  // `do_x509_check` sets the type its comparison expects to 0 at the first SmtpUTF8Mailbox that is a UTF8String, and every
  // rfc822Name after it is then converted to UTF-8, as Latin-1, before it is compared.
  let converting = false
  for (const name of identity.alternativeNames ?? []) {
    if (kind === 'email' && name.kind === 'other') {
      // An SmtpUTF8Mailbox that is no UTF8String is skipped, and so is any other othername.
      if (name.oid !== SMTP_UTF8_MAILBOX || name.value.tag !== 0x0c) continue
      present = true
      converting = true
      const mailbox = name.value.content
      if (mailbox.length === 0) continue
      try { strictUtf8.decode(mailbox) } catch { return 'failed' }
      if (equal(mailbox, asked, flags)) return { found: mailbox }
      continue
    }
    if (name.kind !== kind) continue
    present = true
    if (name.bytes.length > 0 && equal(converting && kind === 'email' ? latin1ToUtf8(name.bytes) : name.bytes, asked, flags)) return { found: name.bytes }
  }
  if (present && (flags & CHECK_FLAGS.alwaysCheckSubject) === 0) return 'none'
  if (kind === 'ip' || (flags & CHECK_FLAGS.neverCheckSubject) !== 0) return 'none'
  const wanted = kind === 'email' ? EMAIL_ADDRESS : COMMON_NAME
  for (const ava of identity.subject.flat()) {
    if (ava.oid !== wanted) continue
    const bytes = Buffer.from(plainValue(ava), 'utf8')
    if (bytes.length > 0 && equal(bytes, asked, flags)) return { found: bytes }
  }
  return 'none'
}

/** A name with an embedded NUL, other than a last one of a string longer than one character, is refused. */
function checked (name: Uint8Array): Uint8Array | undefined {
  const end = name.length > 1 && name[name.length - 1] === 0 ? name.length - 1 : name.length
  return name.subarray(0, end).includes(0) ? undefined : name.subarray(0, end)
}

export function checkHost (identity: Identity, name: Uint8Array, flags: number): Check {
  const asked = checked(name)
  return asked === undefined ? 'invalid' : run(identity, asked, flags, 'dns')
}

export function checkEmail (identity: Identity, name: Uint8Array, flags: number): Check {
  const asked = checked(name)
  return asked === undefined ? 'invalid' : run(identity, asked, flags, 'email')
}

/** `a2i_IPADDRESS`: four decimal numbers separated by dots, or an IPv6 address with `::` and an IPv4 tail allowed; else nothing. */
export function addressBytes (text: string): Uint8Array | undefined {
  if (text.includes(':')) return ipv6Bytes(text)
  const match = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(text)
  if (match === null) return undefined
  const parts = match.slice(1).map(Number)
  return parts.every((part) => part <= 255) ? Uint8Array.from(parts) : undefined
}

function ipv6Bytes (text: string): Uint8Array | undefined {
  const halves = text.split('::')
  if (halves.length > 2) return undefined
  const groups = (part: string, last: boolean): number[] | undefined => {
    if (part === '') return []
    const out: number[] = []
    const fields = part.split(':')
    for (let at = 0; at < fields.length; at++) {
      const field = fields[at]!
      if (field.includes('.')) {
        const four = last && at === fields.length - 1 ? addressBytes(field) : undefined
        if (four === undefined) return undefined
        out.push((four[0]! << 8) | four[1]!, (four[2]! << 8) | four[3]!)
      } else if (/^[0-9a-fA-F]{1,4}$/.test(field)) out.push(parseInt(field, 16))
      else return undefined
    }
    return out
  }
  const head = groups(halves[0]!, halves.length === 1)
  const tail = halves.length === 2 ? groups(halves[1]!, true) : []
  if (head === undefined || tail === undefined) return undefined
  const missing = 8 - head.length - tail.length
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined
  const all = [...head, ...new Array<number>(halves.length === 2 ? missing : 0).fill(0), ...tail]
  return Uint8Array.from(all.flatMap((group) => [group >> 8, group & 0xff]))
}

export function checkIp (identity: Identity, text: string, flags: number): Check {
  const bytes = addressBytes(text)
  return bytes === undefined ? 'invalid' : run(identity, bytes, flags, 'ip')
}
