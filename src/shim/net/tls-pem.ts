// The certificates in the text of `tls.setDefaultCACertificates`, read as Node reads them (OpenSSL's PEM reader), and
// the errors it throws when it cannot. A block is read from its `-----BEGIN <name>-----` line to the `-----END <name>-----`
// line that closes it; only `CERTIFICATE` and `X509 CERTIFICATE` blocks are certificates, every other block is read and
// left, and what lies between blocks is ignored. A certificate is accepted when its base64 decodes to a DER Certificate:
// the shape of RFC 5280's Certificate down to the fields every certificate has, and the content of the types OpenSSL
// checks as it reads (INTEGER, OBJECT IDENTIFIER, BOOLEAN, NULL, UTF8String); not the signature, the dates or a name's
// other string types. Where it is unsure it accepts: it lets a few damaged certificates through that OpenSSL refuses, and
// refuses none that OpenSSL reads. Bytes after the certificate are dropped, as OpenSSL drops them.

import { Buffer } from 'buffer'

/** An error OpenSSL raised while reading PEM: Node's message, `library`, `reason` and `code`. */
function pemError (number: string, reason: string, code: string): Error & { code: string } {
  return Object.assign(new Error(`error:${number}:PEM routines::${reason}`), { library: 'PEM routines', reason, code })
}

const badEndLine = (): Error => pemError('04800066', 'bad end line', 'ERR_OSSL_PEM_BAD_END_LINE')
const badBase64 = (): Error => pemError('04800064', 'bad base64 decode', 'ERR_OSSL_PEM_BAD_BASE64_DECODE')
const badCertificate = (): Error => pemError('0488000D', 'ASN1 lib', 'ERR_OSSL_PEM_ASN1_LIB')

/** Node's error for a list in which no block was a certificate. */
export function noCertificatesError (): Error & { code: string } {
  return Object.assign(new Error('No valid certificates found in the provided array'), { code: 'ERR_CRYPTO_OPERATION_FAILED' })
}

const CERTIFICATE_BLOCKS: ReadonlySet<string> = new Set(['CERTIFICATE', 'X509 CERTIFICATE'])
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/** A line without its trailing white space: `\r`, spaces, tabs and NULs. */
function trimEnd (line: string): string {
  let end = line.length
  while (end > 0 && /[\s\0]/.test(line[end - 1] as string)) end--
  return end === line.length ? line : line.slice(0, end)
}

/** OpenSSL reads a PEM in pieces of 255 characters, a line break included: a longer line never reads as a BEGIN or END line. */
const MAX_MARKER_LINE = 254

/** The name of a block a line opens, or undefined when it opens none. */
function blockName (line: string): string | undefined {
  return line.length >= 16 && line.length <= MAX_MARKER_LINE && line.startsWith('-----BEGIN ') && line.endsWith('-----') ? line.slice(11, -5) : undefined
}

interface Element { readonly tag: number, readonly start: number, readonly end: number }

/** The element at `at` of `bytes`, or undefined when it is not a definite-length element that fits before `limit`. */
function element (bytes: Uint8Array, at: number, limit: number): Element | undefined {
  const tag = bytes[at]
  const first = bytes[at + 1]
  if (tag === undefined || first === undefined || (tag & 0x1f) === 0x1f) return undefined
  let length = first
  let start = at + 2
  if (first >= 0x80) {
    const count = first & 0x7f
    if (count === 0 || count > 4) return undefined
    length = 0
    for (let index = 0; index < count; index++) length = length * 256 + (bytes[start + index] ?? Number.NaN)
    start += count
  }
  const end = start + length
  return Number.isNaN(end) || end > limit ? undefined : { tag, start, end }
}

/** The elements that fill `parent`'s content exactly, or undefined when they do not. */
function children (bytes: Uint8Array, parent: Element): Element[] | undefined {
  const found: Element[] = []
  for (let at = parent.start; at < parent.end;) {
    const next = element(bytes, at, parent.end)
    if (next === undefined) return undefined
    found.push(next)
    at = next.end
  }
  return found
}

const SEQUENCE = 0x30
const SET = 0x31
const INTEGER = 0x02
const OID = 0x06
const BIT_STRING = 0x03
const UTC_TIME = 0x17
const GENERALIZED_TIME = 0x18

/** An AlgorithmIdentifier: a SEQUENCE that starts with an OBJECT IDENTIFIER. */
function isAlgorithm (bytes: Uint8Array, item: Element | undefined): boolean {
  if (item?.tag !== SEQUENCE) return false
  return children(bytes, item)?.[0]?.tag === OID
}

/** A Name: a SEQUENCE of SETs, each holding SEQUENCEs that start with an OBJECT IDENTIFIER. */
function isName (bytes: Uint8Array, item: Element | undefined): boolean {
  if (item?.tag !== SEQUENCE) return false
  const sets = children(bytes, item)
  return sets !== undefined && sets.every((set) => {
    const entries = set.tag === SET ? children(bytes, set) : undefined
    return entries !== undefined && entries.length > 0 && entries.every((entry) => entry.tag === SEQUENCE && children(bytes, entry)?.[0]?.tag === OID)
  })
}

/** A TBSCertificate: every field a certificate has, in order, and the optional ones its version allows. */
function isTbsCertificate (bytes: Uint8Array, tbs: Element): boolean {
  const fields = children(bytes, tbs)
  if (fields === undefined) return false
  let at = 0
  if (fields[at]?.tag === 0xa0) {
    const version = children(bytes, fields[at] as Element)
    if (version?.length !== 1 || version[0]?.tag !== INTEGER) return false
    at++
  }
  if (fields[at++]?.tag !== INTEGER) return false
  if (!isAlgorithm(bytes, fields[at++])) return false
  if (!isName(bytes, fields[at++])) return false
  const validity = fields[at++]
  const times = validity?.tag === SEQUENCE ? children(bytes, validity) : undefined
  if (times?.length !== 2 || !times.every((time) => time.tag === UTC_TIME || time.tag === GENERALIZED_TIME)) return false
  if (!isName(bytes, fields[at++])) return false
  const key = fields[at++]
  const parts = key?.tag === SEQUENCE ? children(bytes, key) : undefined
  if (parts?.length !== 2 || !isAlgorithm(bytes, parts[0]) || parts[1]?.tag !== BIT_STRING) return false
  // issuerUniqueID, subjectUniqueID, then the extensions (a SEQUENCE of SEQUENCEs inside [3]).
  for (const tag of [0x81, 0x82]) if (fields[at]?.tag === tag) at++
  if (fields[at]?.tag === 0xa3) {
    const extensions = children(bytes, fields[at] as Element)
    if (extensions?.length !== 1 || extensions[0]?.tag !== SEQUENCE) return false
    at++
  }
  return at === fields.length
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

/** Whether the content of a primitive element is a value of its universal type, for the types OpenSSL checks as it reads. */
function isValidPrimitive (bytes: Uint8Array, item: Element): boolean {
  const content = bytes.subarray(item.start, item.end)
  switch (item.tag) {
    case 0x00: return false
    case 0x01: return content.length === 1
    case INTEGER: {
      // No bytes, or a leading byte that only repeats the sign, is not an INTEGER.
      const [first = 0, second = 0] = content
      return content.length > 0 && !(content.length > 1 && ((first === 0 && (second & 0x80) === 0) || (first === 0xff && (second & 0x80) !== 0)))
    }
    case 0x05: return content.length === 0
    case OID: {
      // Every arc ends on a byte with the high bit clear, and none starts with a padding byte.
      if (content.length === 0 || ((content[content.length - 1] ?? 0) & 0x80) !== 0) return false
      return content.every((byte, index) => byte !== 0x80 || (index > 0 && ((content[index - 1] ?? 0) & 0x80) !== 0))
    }
    case 0x0c:
      try { utf8.decode(content); return true } catch { return false }
    default: return true
  }
}

/** The deepest nesting of constructed elements OpenSSL reads. */
const MAX_NESTING = 30

/** Whether `item` and everything inside it is well formed DER, down to the content of each primitive OpenSSL checks. */
function isWellFormed (bytes: Uint8Array, item: Element, depth: number): boolean {
  if (depth > MAX_NESTING) return false
  if ((item.tag & 0x20) === 0) return isValidPrimitive(bytes, item)
  const inner = children(bytes, item)
  return inner !== undefined && inner.every((child) => isWellFormed(bytes, child, depth + 1))
}

/** The DER of the certificate `der` starts with, or undefined when it does not start with one. */
function certificateOf (der: Uint8Array): Uint8Array | undefined {
  const outer = element(der, 0, der.length)
  if (outer?.tag !== SEQUENCE) return undefined
  const parts = children(der, outer)
  const [tbs, algorithm, signature] = parts ?? []
  if (parts?.length !== 3 || tbs?.tag !== SEQUENCE || !isAlgorithm(der, algorithm)) return undefined
  if (signature?.tag !== BIT_STRING || signature.end - signature.start < 1 || (der[signature.start] ?? 8) > 7) return undefined
  return isTbsCertificate(der, tbs) && isWellFormed(der, outer, 1) ? der.subarray(0, outer.end) : undefined
}

/**
 * The DER of every certificate in `text`, in order. Throws OpenSSL's error for a block that is not closed by its own
 * END line, for base64 that does not decode, and for a certificate block whose content is not a certificate.
 */
export function certificatesIn (text: string): Uint8Array[] {
  const lines = text.split('\n').map(trimEnd)
  const found: Uint8Array[] = []
  for (let at = 0; at < lines.length;) {
    const name = blockName(lines[at++] ?? '')
    if (name === undefined) continue
    const body: string[] = []
    let closed = false
    while (at < lines.length && !closed) {
      const line = lines[at++] ?? ''
      if (line.length > MAX_MARKER_LINE || !line.startsWith('-----END ')) { body.push(line); continue }
      if (line !== `-----END ${name}-----`) throw badEndLine()
      closed = true
    }
    if (!closed) throw badEndLine()
    // A header (`Proc-Type: ...`) or a blank line inside the block makes it one OpenSSL does not read as data.
    if (body.some((line) => line === '' || line.includes(':'))) continue
    const base64 = body.join('').replace(/[ \t]/g, '')
    if (!BASE64.test(base64) || base64.length % 4 !== 0) throw badBase64()
    if (base64 === '' || !CERTIFICATE_BLOCKS.has(name)) continue
    const certificate = certificateOf(Buffer.from(base64, 'base64'))
    if (certificate === undefined) throw badCertificate()
    found.push(certificate)
  }
  return found
}

/** One certificate as OpenSSL writes it: 64 characters to a line, a line break after the END line. */
export function pemOf (der: Uint8Array): string {
  const base64 = Buffer.from(der).toString('base64')
  return `-----BEGIN CERTIFICATE-----\n${base64.replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`
}
