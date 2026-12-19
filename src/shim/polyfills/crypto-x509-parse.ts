// Reading a certificate: the PEM or DER bytes `new X509Certificate(...)` takes, the fields of the structure (RFC 5280
// section 4.1) with the checks OpenSSL's decoder makes, and the extensions the text forms and `ca` need. A failure is the
// OpenSSL error Node surfaces: a DER that is no certificate fails as a text with no PEM start line does, since Node
// reports the first error of its two attempts.

import { Buffer } from 'buffer'
import { objectIdOf } from './crypto-asn1.js'
import { CertificateFault, type Element, childrenWith, elementsIn, opensslFailure, readElement } from './crypto-x509-der.js'
import { type Name, parseName } from './crypto-x509-name.js'
import { SilentPemFailure, pemBody } from './crypto-x509-pem.js'
import { checkTime } from './crypto-x509-time.js'

export interface Extension { oid: string, critical: boolean, value: Uint8Array }

export interface Certificate {
  /** The certificate's own bytes. */
  der: Uint8Array
  /** The TBSCertificate element: what the signature covers. */
  tbs: Element
  version: number
  serial: Uint8Array
  tbsAlgorithm: Element
  outerAlgorithm: Element
  issuer: Name
  subject: Name
  notBefore: Element
  notAfter: Element
  spki: Element
  extensions: Extension[]
  /** The signature's BIT STRING content: the count of unused bits, then the signature. */
  signature: Uint8Array
}

// ---------------------------------------------------------------------------------------------------- the structure

const SEQUENCE = 0x30
const INTEGER = 0x02
const BIT_STRING = 0x03
const OCTET_STRING = 0x04
const OBJECT_ID = 0x06
const BOOLEAN = 0x01

/** An INTEGER whose content is empty or padded with a needless byte is no INTEGER. */
export function checkInteger (element: Element | undefined): Element {
  if (element === undefined) throw new CertificateFault('field missing')
  const { tag, content } = element
  if (tag !== INTEGER) throw new CertificateFault('wrong tag')
  if (content.length === 0 || (content.length > 1 && ((content[0] === 0 && (content[1]! & 0x80) === 0) || (content[0] === 0xff && (content[1]! & 0x80) !== 0)))) throw new CertificateFault('wrong tag')
  return element
}

function checkAlgorithm (element: Element | undefined): Element {
  const [id] = childrenWith(element, SEQUENCE)
  if (id === undefined) throw new CertificateFault('field missing')
  if (id.tag !== OBJECT_ID) throw new CertificateFault('wrong tag')
  return element!
}

function parseExtension (element: Element): Extension {
  const [id, second, third, ...rest] = childrenWith(element, SEQUENCE)
  if (id === undefined || second === undefined) throw new CertificateFault('field missing')
  const critical = second.tag === BOOLEAN
  const value = critical ? third : second
  if (id.tag !== OBJECT_ID || (!critical && second.tag !== OCTET_STRING)) throw new CertificateFault('wrong tag')
  if (value === undefined) throw new CertificateFault('field missing')
  if (value.tag !== OCTET_STRING || rest.length > 0 || (critical && third?.tag !== OCTET_STRING)) throw new CertificateFault('wrong tag')
  return { oid: objectIdOf({ tag: id.tag, content: id.content }), critical: critical && second.content.some((byte) => byte !== 0), value: value.content }
}

/** The certificate in `element`, which must be a whole `Certificate`. */
function decode (element: Element): Certificate {
  if (element.tag !== SEQUENCE) throw new CertificateFault('wrong tag')
  const [tbs, outerAlgorithm, signature, ...extra] = elementsIn(element.content)
  if (tbs === undefined || outerAlgorithm === undefined || signature === undefined) throw new CertificateFault('field missing')
  if (extra.length > 0 || signature.tag !== BIT_STRING || signature.content.length === 0) throw new CertificateFault('wrong tag')
  const fields = childrenWith(tbs, SEQUENCE)
  let at = 0
  let version = 1
  if (fields[0]?.tag === 0xa0) {
    const inner = checkInteger(elementsIn(fields[0].content)[0])
    version = inner.content.length === 1 ? inner.content[0]! + 1 : 4
    at++
  }
  const serial = checkInteger(fields[at++])
  const tbsAlgorithm = checkAlgorithm(fields[at++])
  const issuer = parseName(fields[at++])
  const [notBefore, notAfter, ...more] = childrenWith(fields[at++], SEQUENCE)
  if (more.length > 0) throw new CertificateFault('wrong tag')
  const subject = parseName(fields[at++])
  const spki = fields[at++]
  const [spkiAlgorithm, spkiKey] = childrenWith(spki, SEQUENCE)
  checkAlgorithm(spkiAlgorithm)
  if (spkiKey?.tag !== BIT_STRING) throw new CertificateFault(spkiKey === undefined ? 'field missing' : 'wrong tag')
  let extensions: Extension[] = []
  for (; at < fields.length; at++) {
    const field = fields[at]!
    if (field.tag === 0xa3) extensions = childrenWith(elementsIn(field.content)[0], SEQUENCE).map(parseExtension)
    else if (field.tag !== 0x81 && field.tag !== 0x82) throw new CertificateFault('wrong tag')
  }
  return {
    der: element.der, tbs, version, serial: serial.content, tbsAlgorithm, outerAlgorithm: checkAlgorithm(outerAlgorithm), issuer, subject,
    notBefore: checkTime(notBefore), notAfter: checkTime(notAfter), spki: spki!, extensions, signature: signature.content
  }
}

// ---------------------------------------------------------------------------------------------------- PEM or DER

/** A certificate as `d2i_X509_AUX` reads it from a PEM body: bytes after it may only be trust settings, a sequence. */
function decodePem (body: Uint8Array): Certificate {
  if (body.length === 0) throw new CertificateFault('wrong tag')
  const { element, end } = readElement(body)
  const certificate = decode(element)
  if (end < body.length) {
    if (body[end] !== SEQUENCE) throw new CertificateFault(body[end] === 0 ? 'wrong tag' : 'too long')
    if (readElement(body, end).end !== body.length) throw new CertificateFault('too long')
  }
  return certificate
}

/** The certificate `bytes` hold, as PEM text or as DER (the DER may be followed by anything). */
export function readCertificate (bytes: Uint8Array): Certificate {
  let first: unknown
  try { return decodePem(pemBody(bytes)) } catch (error) {
    first = error instanceof CertificateFault ? opensslFailure(error.fault) : error instanceof SilentPemFailure ? undefined : error
  }
  try {
    return decode(readElement(bytes).element)
  } catch (error) {
    if (!(error instanceof CertificateFault)) throw error
    throw first ?? opensslFailure(error.fault)
  }
}

// ---------------------------------------------------------------------------------------------------- numbers

/** `BN_bn2hex` of an INTEGER's content: signed, upper case, a whole byte a pair of digits; zero is `0`. */
export function serialText (content: Uint8Array): string {
  let value = 0n
  for (const byte of content) value = (value << 8n) | BigInt(byte)
  const negative = (content[0]! & 0x80) !== 0
  if (negative) value -= 1n << BigInt(8 * content.length)
  if (value === 0n) return '0'
  const digits = (negative ? -value : value).toString(16).toUpperCase()
  return `${negative ? '-' : ''}${digits.length % 2 === 1 ? '0' : ''}${digits}`
}
