// The DER reading `X509Certificate` is built on: elements that keep their own bytes (a certificate hashes and verifies
// the bytes it was given, and a name dumps an unknown attribute as its encoding), the one failure a malformed
// certificate raises, and the OpenSSL errors Node surfaces for it. The element walker is crypto-asn1.ts's; this adds what
// a certificate needs on top of it.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { type ContentReason, DerError, readAsn1 } from './crypto-asn1.js'

/** An element with its tag, its content and its whole encoding. */
export interface Element { tag: number, content: Uint8Array, der: Uint8Array }

/** Why a certificate's bytes are not a certificate, as OpenSSL's `d2i_X509` words it. */
export type Fault = 'wrong tag' | 'too long' | 'field missing' | 'nested asn1 error' | 'explicit length mismatch' | 'sequence length mismatch' | 'too small' | ContentReason

export class CertificateFault extends Error {
  constructor (readonly fault: Fault) { super(fault) }
}

/** The element at `at` of `bytes`, with where it ends. */
export function readElement (bytes: Uint8Array, at = 0): { element: Element, end: number } {
  let read: ReturnType<typeof readAsn1>
  try { read = readAsn1(bytes, at) } catch (error) {
    if (error instanceof DerError) throw new CertificateFault(error.reason ?? (error.message === 'high tag number' ? 'wrong tag' : 'too long'))
    throw error
  }
  return { element: { tag: read.node.tag, content: read.node.content, der: bytes.subarray(at, read.end) }, end: read.end }
}

/** The elements inside `content`, back to back. */
export function elementsIn (content: Uint8Array): Element[] {
  const out: Element[] = []
  for (let at = 0; at < content.length;) {
    const { element, end } = readElement(content, at)
    out.push(element)
    at = end
  }
  return out
}

/** `element`'s children where it has the tag, else a wrong-tag fault. */
export function childrenWith (element: Element | undefined, tag: number): Element[] {
  if (element === undefined) throw new CertificateFault('field missing')
  if (element.tag !== tag) throw new CertificateFault('wrong tag')
  return elementsIn(element.content)
}

/** The one element an EXPLICIT wrapper holds: OpenSSL reads it and fails where more follows (`explicit length mismatch`) or nothing does (`too small`). */
export function explicitContent (element: Element): Element {
  if (element.content.length === 0) throw new CertificateFault('too small')
  const { element: inner, end } = readElement(element.content)
  if (end !== element.content.length) throw new CertificateFault('explicit length mismatch')
  return inner
}

/** A definite-length DER element, its length written in as few bytes as hold it (what `i2d` writes). */
export function encodeElement (tag: number, content: Uint8Array): Uint8Array {
  const length = content.length
  const size = length > 0xffffff ? 4 : length > 0xffff ? 3 : length > 0xff ? 2 : 1
  const head = length < 0x80 ? [tag, length] : [tag, 0x80 | size, ...Array.from({ length: size }, (_, at) => Math.floor(length / 256 ** (size - 1 - at)) % 256)]
  const out = new Uint8Array(head.length + length)
  out.set(head)
  out.set(content, head.length)
  return out
}

export const upperHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex').toUpperCase()

const OPENSSL: Record<string, [code: string, hex: string, library: string, reason: string]> = {
  'no start line': ['ERR_OSSL_PEM_NO_START_LINE', '0480006C', 'PEM routines', 'no start line'],
  'bad end line': ['ERR_OSSL_PEM_BAD_END_LINE', '04800066', 'PEM routines', 'bad end line'],
  'bad base64 decode': ['ERR_OSSL_PEM_BAD_BASE64_DECODE', '04800064', 'PEM routines', 'bad base64 decode'],
  'not proc type': ['ERR_OSSL_PEM_NOT_PROC_TYPE', '0480006B', 'PEM routines', 'not proc type'],
  'bad iv chars': ['ERR_OSSL_PEM_BAD_IV_CHARS', '04800067', 'PEM routines', 'bad iv chars'],
  'not encrypted': ['ERR_OSSL_PEM_NOT_ENCRYPTED', '0480006A', 'PEM routines', 'not encrypted'],
  'not dek info': ['ERR_OSSL_PEM_NOT_DEK_INFO', '04800069', 'PEM routines', 'not dek info'],
  'unsupported encryption': ['ERR_OSSL_PEM_UNSUPPORTED_ENCRYPTION', '04800072', 'PEM routines', 'unsupported encryption'],
  'unexpected dek iv': ['ERR_OSSL_PEM_UNEXPECTED_DEK_IV', '04800082', 'PEM routines', 'unexpected dek iv'],
  'passed a null parameter': ['ERR_OSSL_BIO_PASSED_A_NULL_PARAMETER', '100C0102', 'BIO routines', 'passed a null parameter'],
  'wrong tag': ['ERR_OSSL_ASN1_WRONG_TAG', '068000A8', 'asn1 encoding routines', 'wrong tag'],
  'too long': ['ERR_OSSL_ASN1_TOO_LONG', '0680009B', 'asn1 encoding routines', 'too long'],
  'field missing': ['ERR_OSSL_ASN1_FIELD_MISSING', '06800079', 'asn1 encoding routines', 'field missing'],
  'nested asn1 error': ['ERR_OSSL_ASN1_NESTED_ASN1_ERROR', '0688010A', 'asn1 encoding routines', 'nested asn1 error'],
  'explicit length mismatch': ['ERR_OSSL_ASN1_EXPLICIT_LENGTH_MISMATCH', '06800077', 'asn1 encoding routines', 'explicit length mismatch'],
  'sequence length mismatch': ['ERR_OSSL_ASN1_SEQUENCE_LENGTH_MISMATCH', '06800094', 'asn1 encoding routines', 'sequence length mismatch'],
  'too small': ['ERR_OSSL_ASN1_TOO_SMALL', '068000E0', 'asn1 encoding routines', 'too small'],
  'invalid object encoding': ['ERR_OSSL_ASN1_INVALID_OBJECT_ENCODING', '068000D8', 'asn1 encoding routines', 'invalid object encoding'],
  'boolean is wrong length': ['ERR_OSSL_ASN1_BOOLEAN_IS_WRONG_LENGTH', '0680006A', 'asn1 encoding routines', 'boolean is wrong length'],
  'null is wrong length': ['ERR_OSSL_ASN1_NULL_IS_WRONG_LENGTH', '06800090', 'asn1 encoding routines', 'null is wrong length'],
  'string too short': ['ERR_OSSL_ASN1_STRING_TOO_SHORT', '06800098', 'asn1 encoding routines', 'string too short'],
  'invalid bit string bits left': ['ERR_OSSL_ASN1_INVALID_BIT_STRING_BITS_LEFT', '068000DC', 'asn1 encoding routines', 'invalid bit string bits left'],
  'illegal zero content': ['ERR_OSSL_ASN1_ILLEGAL_ZERO_CONTENT', '068000DE', 'asn1 encoding routines', 'illegal zero content'],
  'illegal padding': ['ERR_OSSL_ASN1_ILLEGAL_PADDING', '068000DD', 'asn1 encoding routines', 'illegal padding'],
  'bmpstring is wrong length': ['ERR_OSSL_ASN1_BMPSTRING_IS_WRONG_LENGTH', '068000D6', 'asn1 encoding routines', 'bmpstring is wrong length'],
  'universalstring is wrong length': ['ERR_OSSL_ASN1_UNIVERSALSTRING_IS_WRONG_LENGTH', '068000D7', 'asn1 encoding routines', 'universalstring is wrong length'],
  'type not primitive': ['ERR_OSSL_ASN1_TYPE_NOT_PRIMITIVE', '068000C3', 'asn1 encoding routines', 'type not primitive'],
  'type not constructed': ['ERR_OSSL_ASN1_TYPE_NOT_CONSTRUCTED', '0680009C', 'asn1 encoding routines', 'type not constructed'],
  'unexpected eoc': ['ERR_OSSL_ASN1_UNEXPECTED_EOC', '0680009F', 'asn1 encoding routines', 'unexpected eoc']
}

/** The error Node throws for an OpenSSL failure: `error:<hex>:<library>::<reason>`, with its `code`, `library` and `reason`. */
export function opensslFailure (reason: keyof typeof OPENSSL): Error & { code: string } {
  const [code, hex, library, text] = OPENSSL[reason]!
  return Object.assign(codedError(Error, code, `error:${hex}:${library}::${text}`), { library, reason: text })
}
