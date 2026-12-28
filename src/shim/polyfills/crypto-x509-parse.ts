// Reading a certificate: the PEM or DER bytes `new X509Certificate(...)` takes, the fields of the structure (RFC 5280
// section 4.1) with the checks OpenSSL's decoder makes, and the extensions the text forms and `ca` need. A failure is the
// OpenSSL error Node surfaces: a DER that is no certificate fails as a text with no PEM start line does, since Node
// reports the first error of its two attempts.

import { Buffer } from 'buffer'
import { objectIdOf } from './crypto-asn1.js'
import { CertificateFault, type Element, childrenWith, elementsIn, explicitContent, opensslFailure, readElement } from './crypto-x509-der.js'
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

/** An INTEGER: the element's own content (an empty or padded one is refused as it is read) under the tag asked. */
export function checkInteger (element: Element | undefined): Element {
  if (element === undefined) throw new CertificateFault('field missing')
  if (element.tag !== INTEGER) throw new CertificateFault('wrong tag')
  return element
}

/** An AlgorithmIdentifier: an object identifier, then at most one parameter of any type. */
function checkAlgorithm (element: Element | undefined): Element {
  const [id, parameters, ...rest] = childrenWith(element, SEQUENCE)
  if (id === undefined) throw new CertificateFault('field missing')
  if (id.tag !== OBJECT_ID) throw new CertificateFault('wrong tag')
  if (rest.length > 0) throw new CertificateFault('sequence length mismatch')
  if (parameters !== undefined && parameters.tag === 0 && parameters.content.length === 0) throw new CertificateFault('unexpected eoc')
  return element!
}

function parseExtension (element: Element): Extension {
  const [id, second, third, ...rest] = childrenWith(element, SEQUENCE)
  if (id === undefined || second === undefined) throw new CertificateFault('field missing')
  const critical = second.tag === BOOLEAN
  const value = critical ? third : second
  if (id.tag !== OBJECT_ID || (!critical && second.tag !== OCTET_STRING)) throw new CertificateFault('wrong tag')
  if (value === undefined) throw new CertificateFault('field missing')
  if (value.tag !== OCTET_STRING || (critical && third?.tag !== OCTET_STRING)) throw new CertificateFault('wrong tag')
  // The extension is `extnID, critical DEFAULT FALSE, extnValue`: nothing may follow the value.
  if (rest.length > 0 || (!critical && third !== undefined)) throw new CertificateFault('sequence length mismatch')
  return { oid: objectIdOf({ tag: id.tag, content: id.content }), critical: critical && second.content.some((byte) => byte !== 0), value: value.content }
}

/** The certificate in `element`, which must be a whole `Certificate`. */
function decode (element: Element): Certificate {
  if (element.tag !== SEQUENCE) throw new CertificateFault('wrong tag')
  const [tbs, outerAlgorithm, signature, ...extra] = elementsIn(element.content)
  if (tbs === undefined || outerAlgorithm === undefined || signature === undefined) throw new CertificateFault('field missing')
  if (signature.tag !== BIT_STRING) throw new CertificateFault('wrong tag')
  if (extra.length > 0) throw new CertificateFault('sequence length mismatch')
  const fields = childrenWith(tbs, SEQUENCE)
  let at = 0
  let version = 1
  if (fields[0]?.tag === 0xa0) {
    const inner = checkInteger(explicitContent(fields[0]))
    version = inner.content.length === 1 ? inner.content[0]! + 1 : 4
    at++
  }
  const serial = checkInteger(fields[at++])
  const tbsAlgorithm = checkAlgorithm(fields[at++])
  const issuer = parseName(fields[at++])
  const [notBefore, notAfter, ...more] = childrenWith(fields[at++], SEQUENCE)
  if (more.length > 0) throw new CertificateFault('sequence length mismatch')
  const subject = parseName(fields[at++])
  const spki = fields[at++]
  const [spkiAlgorithm, spkiKey, ...spkiExtra] = childrenWith(spki, SEQUENCE)
  checkAlgorithm(spkiAlgorithm)
  if (spkiKey?.tag !== BIT_STRING) throw new CertificateFault(spkiKey === undefined ? 'field missing' : 'wrong tag')
  if (spkiExtra.length > 0) throw new CertificateFault('sequence length mismatch')
  let extensions: Extension[] = []
  for (; at < fields.length; at++) {
    const field = fields[at]!
    if (field.tag === 0xa3) extensions = childrenWith(explicitContent(field), SEQUENCE).map(parseExtension)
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

/** The certificate `bytes` hold as DER, as a handshake carries it: they are never searched for a PEM block. */
export function readDerCertificate (bytes: Uint8Array): Certificate {
  try {
    return decode(readElement(bytes).element)
  } catch (error) {
    if (!(error instanceof CertificateFault)) throw error
    throw opensslFailure(error.fault)
  }
}

// ---------------------------------------------------------------------------------------------------- numbers

/**
 * `BN_bn2hex` of an INTEGER's content: signed, upper case, a whole byte a pair of digits; zero is `0`. Built from the hex
 * text of the bytes, with the two's complement of a negative one taken byte by byte: the work is linear in the length,
 * where shifting a `bigint` in a byte at a time costs its square, and a serial's length is the sender's.
 */
export function serialText (content: Uint8Array): string {
  const negative = (content[0]! & 0x80) !== 0
  let magnitude = content
  if (negative) {
    magnitude = new Uint8Array(content.length)
    for (let at = content.length - 1, carry = 1; at >= 0; at--) {
      const sum = (~content[at]! & 0xff) + carry
      magnitude[at] = sum & 0xff
      carry = sum >> 8
    }
  }
  let from = 0
  while (from < magnitude.length && magnitude[from] === 0) from++
  if (from === magnitude.length) return '0'
  return `${negative ? '-' : ''}${Buffer.from(magnitude.buffer, magnitude.byteOffset + from, magnitude.length - from).toString('hex').toUpperCase()}`
}
