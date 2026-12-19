// The general names of an X.509 certificate (RFC 5280 section 4.2.1.6): read from the bytes of a `subjectAltName` or
// `authorityInfoAccess` extension and printed as Node prints them (`DNS:example.com, IP Address:1.2.3.4`), including its
// quoting of a value that is not plain text. A malformed extension is `undefined`, as a failed decode is for Node.

import { Buffer } from 'buffer'
import { objectIdOf } from './crypto-asn1.js'
import { CertificateFault, type Element, childrenWith, elementsIn, readElement } from './crypto-x509-der.js'
import { type Name, parseName, printName } from './crypto-x509-name.js'
import { longName } from './crypto-x509-oids.js'

export type GeneralName =
  | { kind: 'dns' | 'email' | 'uri' | 'ip', bytes: Uint8Array }
  | { kind: 'dir', name: Name }
  | { kind: 'rid', oid: string }
  | { kind: 'other', oid: string, value: Element | undefined }
  | { kind: 'edi' | 'x400' }

/** One `GeneralName`: its context tag says which kind it is, and a tag outside the nine is no general name. */
export function parseGeneralName (element: Element): GeneralName {
  switch (element.tag) {
    case 0xa0: {
      const [id, wrapped, ...rest] = elementsIn(element.content)
      if (id === undefined || wrapped === undefined) throw new CertificateFault('field missing')
      if (id.tag !== 0x06 || wrapped.tag !== 0xa0 || rest.length > 0) throw new CertificateFault('wrong tag')
      return { kind: 'other', oid: objectIdOf({ tag: id.tag, content: id.content }), value: elementsIn(wrapped.content)[0] }
    }
    case 0x81: return { kind: 'email', bytes: element.content }
    case 0x82: return { kind: 'dns', bytes: element.content }
    case 0x86: return { kind: 'uri', bytes: element.content }
    case 0x87: return { kind: 'ip', bytes: element.content }
    case 0x88: return { kind: 'rid', oid: objectIdOf({ tag: 0x06, content: element.content }) }
    case 0xa3: return { kind: 'x400' }
    case 0xa4: return { kind: 'dir', name: parseName(elementsIn(element.content)[0]) }
    case 0xa5: return { kind: 'edi' }
    default: throw new CertificateFault('wrong tag')
  }
}

/** `GeneralNames`: a sequence of general names. */
export function parseGeneralNames (content: Uint8Array): GeneralName[] {
  return childrenWith(readElement(content).element, 0x30).map(parseGeneralName)
}

// ---------------------------------------------------------------------------------------------------- printing

const UNICODE_ESCAPE = (byte: number): string => `\\u${byte.toString(16).padStart(4, '0')}`

/**
 * A value as Node prints it: as it is when it holds no `"`, `\`, `,` or `'` and no control character (and, for a value
 * that is not UTF-8, no byte past `~`), else in double quotes with `"` and `\` escaped, a comma and every control
 * character (and every such byte) as `\u00xx`. `prefix` is what a safe value follows and what an unsafe one's quote
 * encloses.
 */
function altName (bytes: Uint8Array, utf8: boolean, prefix = ''): string {
  const plain = (byte: number): boolean => byte !== 0x22 && byte !== 0x5c && byte !== 0x2c && byte !== 0x27 && byte >= 0x20 && (utf8 ? byte !== 0x7f : byte <= 0x7e)
  if (bytes.every(plain)) return `${prefix}${Buffer.from(bytes).toString(utf8 ? 'utf8' : 'latin1')}`
  const out: number[] = [...Buffer.from(`"${prefix}`)]
  for (const byte of bytes) {
    if (byte === 0x22 || byte === 0x5c) out.push(0x5c, byte)
    else if (byte === 0x27) out.push(byte)
    else if (byte < 0x20 || byte === 0x2c || byte === 0x7f || (!utf8 && byte > 0x7e)) out.push(...Buffer.from(UNICODE_ESCAPE(byte)))
    else out.push(...(utf8 || byte < 0x80 ? [byte] : Buffer.from(UNICODE_ESCAPE(byte))))
  }
  out.push(0x22)
  return Buffer.from(out).toString(utf8 ? 'utf8' : 'latin1')
}

/** The kinds of `othername` Node names, with the string type each holds. */
const OTHER_NAMES: Record<string, { label: string, tag: number }> = {
  '1.3.6.1.5.5.7.8.9': { label: 'SmtpUTF8Mailbox', tag: 0x0c },
  '1.3.6.1.5.5.7.8.7': { label: 'SRVName', tag: 0x16 },
  '1.3.6.1.5.5.7.8.5': { label: 'XmppAddr', tag: 0x0c },
  '1.3.6.1.4.1.311.20.2.3': { label: 'UPN', tag: 0x0c },
  '1.3.6.1.5.5.7.8.8': { label: 'NAIRealm', tag: 0x0c }
}

function ipText (bytes: Uint8Array): string {
  if (bytes.length === 4) return bytes.join('.')
  if (bytes.length !== 16) return `<invalid length=${bytes.length}>`
  return Array.from({ length: 8 }, (_, at) => ((bytes[2 * at]! << 8) | bytes[2 * at + 1]!).toString(16).toUpperCase()).join(':')
}

/** One general name in Node's text. */
export function generalNameText (name: GeneralName): string {
  switch (name.kind) {
    case 'dns': return `DNS:${altName(name.bytes, false)}`
    case 'email': return `email:${altName(name.bytes, false)}`
    case 'uri': return `URI:${altName(name.bytes, false)}`
    case 'dir': return `DirName:${altName(Buffer.from(printName(name.name, 'rfc2253'), 'utf8'), true)}`
    case 'ip': return `IP Address:${ipText(name.bytes)}`
    case 'rid': return `Registered ID:${name.oid}`
    case 'edi': return 'EdiPartyName:<unsupported>'
    case 'x400': return 'X400Name:<unsupported>'
    case 'other': {
      const known = OTHER_NAMES[name.oid]
      if (known === undefined || name.value === undefined || name.value.tag !== known.tag) return 'othername:<unsupported>'
      return `othername:${altName(name.value.content, known.tag === 0x0c, `${known.label}:`)}`
    }
  }
}

/** The text of a `subjectAltName` extension's value, or `undefined` where it is not general names. */
export function subjectAltNameText (value: Uint8Array): string | undefined {
  try { return parseGeneralNames(value).map(generalNameText).join(', ') } catch (error) {
    if (error instanceof CertificateFault) return undefined
    throw error
  }
}

/** The text of an `authorityInfoAccess` extension's value, one `<method> - <location>` a line, or `undefined` where it does not decode. */
export function infoAccessText (value: Uint8Array): string | undefined {
  try {
    return childrenWith(readElement(value).element, 0x30).map((description) => {
      const [method, location, ...rest] = childrenWith(description, 0x30)
      if (method === undefined || location === undefined) throw new CertificateFault('field missing')
      if (method.tag !== 0x06 || rest.length > 0) throw new CertificateFault('wrong tag')
      return `${longName(objectIdOf({ tag: method.tag, content: method.content }))} - ${generalNameText(parseGeneralName(location))}`
    }).join('\n')
  } catch (error) {
    if (error instanceof CertificateFault) return undefined
    throw error
  }
}
