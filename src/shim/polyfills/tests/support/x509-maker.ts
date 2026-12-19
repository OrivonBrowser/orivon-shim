// Makes X.509 certificates byte by byte, for the tests of `X509Certificate`: any name, any string type, any extension,
// signed by Node's own `crypto.sign`. It writes DER with its own few lines of encoder, not the shim's codec, so a
// mistake in the codec under test cannot make a certificate that the test then reads back the same wrong way.

import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto'

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

function lengthOf (length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length)
  const bytes: number[] = []
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256)
  return Uint8Array.of(0x80 | bytes.length, ...bytes)
}

/** One DER element. */
export const der = (tag: number, ...content: Uint8Array[]): Uint8Array => {
  const body = concat(...content)
  return concat(Uint8Array.of(tag), lengthOf(body.length), body)
}
export const seq = (...items: Uint8Array[]): Uint8Array => der(0x30, ...items)
export const set = (...items: Uint8Array[]): Uint8Array => der(0x31, ...items)
export const ctx = (number: number, ...items: Uint8Array[]): Uint8Array => der(0xa0 | number, ...items)
/** An implicit context-specific primitive: the tag replaces the type's own. */
export const implicit = (number: number, content: Uint8Array): Uint8Array => der(0x80 | number, content)
export const octets = (bytes: Uint8Array): Uint8Array => der(0x04, bytes)
export const nul = (): Uint8Array => der(0x05)
export const bool = (value: boolean): Uint8Array => der(0x01, Uint8Array.of(value ? 0xff : 0))
export const bits = (bytes: Uint8Array, unused = 0): Uint8Array => der(0x03, Uint8Array.of(unused), bytes)

export function oid (text: string): Uint8Array {
  const arcs = text.split('.').map(Number)
  const out: number[] = [arcs[0]! * 40 + arcs[1]!]
  for (const arc of arcs.slice(2)) {
    const group = [arc & 0x7f]
    for (let rest = Math.floor(arc / 128); rest > 0; rest = Math.floor(rest / 128)) group.unshift((rest & 0x7f) | 0x80)
    out.push(...group)
  }
  return der(0x06, Uint8Array.from(out))
}

/** An INTEGER from a bigint (two's complement, so a negative value is possible) or from raw content bytes. */
export function int (value: bigint | Uint8Array): Uint8Array {
  if (value instanceof Uint8Array) return der(0x02, value)
  let length = 1
  while (value < -(1n << BigInt(8 * length - 1)) || value >= (1n << BigInt(8 * length - 1))) length++
  const unsigned = value < 0n ? value + (1n << BigInt(8 * length)) : value
  return der(0x02, Uint8Array.from(Buffer.from(unsigned.toString(16).padStart(length * 2, '0'), 'hex')))
}

export type StringKind = 'utf8' | 'printable' | 'ia5' | 'teletex' | 'bmp' | 'universal' | 'numeric' | 'visible' | 'general' | 'graphic' | 'videotex'
const STRING_TAGS: Record<StringKind, number> = { utf8: 0x0c, printable: 0x13, ia5: 0x16, teletex: 0x14, bmp: 0x1e, universal: 0x1c, numeric: 0x12, visible: 0x1a, general: 0x1b, graphic: 0x19, videotex: 0x15 }

/** A string element of the kind asked. A `Uint8Array` is the content as it is (so a malformed string can be made). */
export function str (kind: StringKind, value: string | Uint8Array): Uint8Array {
  if (value instanceof Uint8Array) return der(STRING_TAGS[kind], value)
  let bytes: Buffer
  if (kind === 'utf8') bytes = Buffer.from(value, 'utf8')
  else if (kind === 'bmp') bytes = Buffer.from(value, 'utf16le').swap16()
  else if (kind === 'universal') bytes = Buffer.concat([...value].map((char) => { const b = Buffer.alloc(4); b.writeUInt32BE(char.codePointAt(0)!); return b }))
  else bytes = Buffer.from(value, 'latin1')
  return der(STRING_TAGS[kind], bytes)
}

export interface Ava { oid: string, kind?: StringKind, value: string | Uint8Array, raw?: Uint8Array }
/** A name: a list of RDNs, each a list of attribute values (more than one in an RDN makes it multi-valued). */
export type NameSpec = Array<Ava | Ava[]>

export function name (spec: NameSpec): Uint8Array {
  return seq(...spec.map((rdn) => set(...(Array.isArray(rdn) ? rdn : [rdn]).map((ava) => seq(oid(ava.oid), ava.raw ?? str(ava.kind ?? 'utf8', ava.value))))))
}

/** A time as `YYMMDDHHMMSSZ` (UTCTime) or `YYYYMMDDHHMMSSZ` (GeneralizedTime), by the year unless a kind is given. */
export function time (value: string | Date, kind?: 'utc' | 'generalized'): Uint8Array {
  if (typeof value === 'string') return der(kind === 'utc' || (kind === undefined && value.length === 13) ? 0x17 : 0x18, Buffer.from(value, 'latin1'))
  const text = value.toISOString().replace(/[-:T]/g, '').replace(/\.\d+Z$/, 'Z')
  const year = value.getUTCFullYear()
  return kind === 'generalized' || (kind === undefined && (year < 1950 || year > 2049)) ? der(0x18, Buffer.from(text, 'latin1')) : der(0x17, Buffer.from(text.slice(2), 'latin1'))
}

const timeElement = (value: string | Date | Uint8Array): Uint8Array => value instanceof Uint8Array ? value : time(value)

// ---------------------------------------------------------------------------------------------------- general names

export type GeneralName =
  | { dns: string | Uint8Array } | { email: string | Uint8Array } | { uri: string | Uint8Array } | { ip: Uint8Array }
  | { dir: NameSpec } | { rid: string } | { other: { oid: string, value: Uint8Array } } | { edi: Uint8Array } | { x400: Uint8Array } | { raw: Uint8Array }

const latin = (value: string | Uint8Array): Uint8Array => typeof value === 'string' ? Buffer.from(value, 'latin1') : value

export function generalName (entry: GeneralName): Uint8Array {
  if ('dns' in entry) return implicit(2, latin(entry.dns))
  if ('email' in entry) return implicit(1, latin(entry.email))
  if ('uri' in entry) return implicit(6, latin(entry.uri))
  if ('ip' in entry) return implicit(7, entry.ip)
  if ('dir' in entry) return ctx(4, name(entry.dir))
  if ('rid' in entry) return implicit(8, oid(entry.rid).subarray(2))
  if ('other' in entry) return ctx(0, oid(entry.other.oid), ctx(0, entry.other.value))
  if ('edi' in entry) return ctx(5, entry.edi)
  if ('x400' in entry) return ctx(3, entry.x400)
  return entry.raw
}

// ---------------------------------------------------------------------------------------------------- extensions

export interface Extension { oid: string, critical?: boolean, value: Uint8Array }
const extension = (id: string, value: Uint8Array, critical = false): Extension => ({ oid: id, critical, value })

export const subjectAltName = (names: GeneralName[], critical = false): Extension => extension('2.5.29.17', seq(...names.map(generalName)), critical)
export const authorityInfoAccess = (entries: Array<{ method: string, location: GeneralName }>): Extension =>
  extension('1.3.6.1.5.5.7.1.1', seq(...entries.map((entry) => seq(oid(entry.method), generalName(entry.location)))))
export const basicConstraints = (ca: boolean, pathLength?: number, critical = true): Extension =>
  extension('2.5.29.19', seq(...(ca ? [bool(true)] : []), ...(pathLength === undefined ? [] : [int(BigInt(pathLength))])), critical)
/** Bit 0 is digitalSignature ... bit 8 decipherOnly, as RFC 5280 numbers them. */
export function keyUsage (setBits: number[], critical = true): Extension {
  const bytes = new Uint8Array(setBits.some((bit) => bit >= 8) ? 2 : 1)
  for (const bit of setBits) bytes[bit >> 3]! |= 0x80 >> (bit & 7)
  const last = bytes.length === 2 && bytes[1] !== 0 ? 1 : 0
  const used = last === 1 ? bytes : bytes.subarray(0, 1)
  const tail = used[used.length - 1]!
  let unused = 0
  while (unused < 8 && (tail & (1 << unused)) === 0) unused++
  return extension('2.5.29.15', bits(used, unused === 8 ? 0 : unused), critical)
}
export const extendedKeyUsage = (oids: string[], critical = false): Extension => extension('2.5.29.37', seq(...oids.map(oid)), critical)
export const subjectKeyIdentifier = (id: Uint8Array): Extension => extension('2.5.29.14', octets(id))
export const authorityKeyIdentifier = (parts: { keyId?: Uint8Array, issuer?: GeneralName[], serial?: bigint }): Extension => extension('2.5.29.35', seq(
  ...(parts.keyId === undefined ? [] : [implicit(0, parts.keyId)]),
  ...(parts.issuer === undefined ? [] : [ctx(1, ...parts.issuer.map(generalName))]),
  ...(parts.serial === undefined ? [] : [implicit(2, int(parts.serial).subarray(2))])))
export const rawExtension = extension

// ---------------------------------------------------------------------------------------------------- the certificate

export type SignatureKind = 'rsa-md5' | 'rsa-sha1' | 'rsa-sha224' | 'rsa-sha256' | 'rsa-sha384' | 'rsa-sha512' | 'ecdsa-sha1' | 'ecdsa-sha256' | 'ecdsa-sha384' | 'ecdsa-sha512' | 'ed25519' | 'rsa-pss-sha256'

const SIGNATURES: Record<SignatureKind, { oid: string, digest: string | null, params: 'null' | 'none' | 'pss' }> = {
  'rsa-md5': { oid: '1.2.840.113549.1.1.4', digest: 'md5', params: 'null' },
  'rsa-sha1': { oid: '1.2.840.113549.1.1.5', digest: 'sha1', params: 'null' },
  'rsa-sha224': { oid: '1.2.840.113549.1.1.14', digest: 'sha224', params: 'null' },
  'rsa-sha256': { oid: '1.2.840.113549.1.1.11', digest: 'sha256', params: 'null' },
  'rsa-sha384': { oid: '1.2.840.113549.1.1.12', digest: 'sha384', params: 'null' },
  'rsa-sha512': { oid: '1.2.840.113549.1.1.13', digest: 'sha512', params: 'null' },
  'ecdsa-sha1': { oid: '1.2.840.10045.4.1', digest: 'sha1', params: 'none' },
  'ecdsa-sha256': { oid: '1.2.840.10045.4.3.2', digest: 'sha256', params: 'none' },
  'ecdsa-sha384': { oid: '1.2.840.10045.4.3.3', digest: 'sha384', params: 'none' },
  'ecdsa-sha512': { oid: '1.2.840.10045.4.3.4', digest: 'sha512', params: 'none' },
  ed25519: { oid: '1.3.101.112', digest: null, params: 'none' },
  'rsa-pss-sha256': { oid: '1.2.840.113549.1.1.10', digest: 'sha256', params: 'pss' }
}

const PSS_SHA256 = seq(ctx(0, seq(oid('2.16.840.1.101.3.4.2.1'), nul())), ctx(1, seq(oid('1.2.840.113549.1.1.8'), seq(oid('2.16.840.1.101.3.4.2.1'), nul()))), ctx(2, int(32n)))

export function signatureAlgorithm (kind: SignatureKind): Uint8Array {
  const { oid: id, params } = SIGNATURES[kind]
  return seq(oid(id), ...(params === 'null' ? [nul()] : params === 'pss' ? [PSS_SHA256] : []))
}

export interface CertificateSpec {
  /** 1, 2 or 3; a version 1 certificate has no version field and no extensions. Default 3. */
  version?: 1 | 2 | 3
  serial?: bigint | Uint8Array
  issuer?: NameSpec
  subject?: NameSpec
  /** A string or a `Date` is written as a time element; a `Uint8Array` is the element as it is (so any time type and text can be made). */
  notBefore?: string | Date | Uint8Array
  notAfter?: string | Date | Uint8Array
  /** Written as given when a `Uint8Array`; else the SubjectPublicKeyInfo of this key. */
  publicKey?: KeyObject | Uint8Array
  extensions?: Extension[]
  /** The algorithm written in the TBSCertificate and in the outer structure, and the one that signs. */
  signature?: SignatureKind
  /** The key that signs. */
  signer?: KeyObject
  /** The algorithm the outer structure names, where it differs from the TBSCertificate's. */
  outerSignature?: SignatureKind
  /** The signature bytes in place of the real one. */
  signatureBytes?: Uint8Array
}

export interface MadeCertificate { der: Uint8Array, pem: string, tbs: Uint8Array }

const toPem = (bytes: Uint8Array, label = 'CERTIFICATE'): string => `-----BEGIN ${label}-----\n${(Buffer.from(bytes).toString('base64').match(/.{1,64}/g) ?? []).join('\n')}\n-----END ${label}-----\n`

export function makeCertificate (spec: CertificateSpec): MadeCertificate {
  const signer = spec.signer
  if (signer === undefined) throw new Error('makeCertificate needs a signer')
  const kind = spec.signature ?? 'rsa-sha256'
  const version = spec.version ?? 3
  const subject: NameSpec = spec.subject ?? [{ oid: '2.5.4.3', value: 'subject' }]
  const spki = spec.publicKey instanceof Uint8Array ? spec.publicKey : Uint8Array.from((spec.publicKey?.type === 'public' ? spec.publicKey : createPublicKey(spec.publicKey ?? signer)).export({ type: 'spki', format: 'der' }))
  const extensions = spec.extensions ?? []
  const tbs = seq(
    ...(version === 1 ? [] : [ctx(0, int(BigInt(version - 1)))]),
    int(spec.serial ?? 1n),
    signatureAlgorithm(kind),
    name(spec.issuer ?? subject),
    seq(timeElement(spec.notBefore ?? '260101000000Z'), timeElement(spec.notAfter ?? '360101000000Z')),
    name(subject),
    spki,
    ...(extensions.length === 0 || version !== 3 ? [] : [ctx(3, seq(...extensions.map((ext) => seq(oid(ext.oid), ...(ext.critical === true ? [bool(true)] : []), octets(ext.value)))))])
  )
  const { digest } = SIGNATURES[kind]
  const signed = spec.signatureBytes ?? new Uint8Array(sign(digest, tbs, kind === 'rsa-pss-sha256' ? { key: signer, padding: 6, saltLength: 32 } : signer))
  const certificate = seq(tbs, signatureAlgorithm(spec.outerSignature ?? kind), bits(signed))
  return { der: certificate, pem: toPem(certificate), tbs }
}

export { createHash, createPrivateKey, toPem }
