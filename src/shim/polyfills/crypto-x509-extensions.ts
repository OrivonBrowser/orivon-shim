// The extensions of a certificate that the questions `X509Certificate` answers depend on, decoded as OpenSSL decodes them:
// basic constraints, key usage, extended key usage, the two key identifiers and the alternative names. An extension that is
// present twice or does not decode makes the certificate invalid, which is what `ca` and `checkIssued` weigh
// (`x509v3_cache_extensions`).

import { objectIdOf } from './crypto-asn1.js'
import { CertificateFault, type Element, childrenWith, elementsIn, readElement } from './crypto-x509-der.js'
import { type GeneralName, Undecided, parseGeneralName, parseGeneralNames } from './crypto-x509-names.js'
import { type Certificate, type Extension } from './crypto-x509-parse.js'

/** What looking an extension up found: none, one that is unusable (twice, or not decoding), one in a form this build cannot judge, or its decoded form. */
export type Lookup<T> = { state: 'absent' } | { state: 'invalid' } | { state: 'undecided', reason: string } | { state: 'ok', value: T }

export const EXTENSIONS = {
  subjectKeyIdentifier: '2.5.29.14',
  keyUsage: '2.5.29.15',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  authorityKeyIdentifier: '2.5.29.35',
  extendedKeyUsage: '2.5.29.37',
  authorityInfoAccess: '1.3.6.1.5.5.7.1.1',
  proxyCertInfo: '1.3.6.1.5.5.7.1.14',
  nsCertType: '2.16.840.1.113730.1.1',
  nameConstraints: '2.5.29.30',
  crlDistributionPoints: '2.5.29.31',
  ipAddressBlocks: '1.3.6.1.5.5.7.1.7',
  autonomousSystemIds: '1.3.6.1.5.5.7.1.8'
} as const

/** The first extension with `oid`, as `X509_get_ext_by_NID` finds it. */
export const firstExtension = (extensions: Extension[], oid: string): Extension | undefined => extensions.find((extension) => extension.oid === oid)

/** `X509_get_ext_d2i`: the one extension with `oid`, decoded by `decode`, which answers `undefined` for bytes it cannot read. */
export function lookup<T> (extensions: Extension[], oid: string, decode: (value: Uint8Array) => T | undefined): Lookup<T> {
  const found = extensions.filter((extension) => extension.oid === oid)
  if (found.length === 0) return { state: 'absent' }
  if (found.length > 1) return { state: 'invalid' }
  let value: T | undefined
  try { value = decode(found[0]!.value) } catch (error) {
    if (error instanceof Undecided) return { state: 'undecided', reason: error.message }
    if (!(error instanceof CertificateFault)) throw error
  }
  return value === undefined ? { state: 'invalid' } : { state: 'ok', value }
}

const one = (value: Uint8Array): Element => readElement(value).element

export interface BasicConstraints { ca: boolean, pathLengthNegative: boolean, hasPathLength: boolean }

function decodeBasicConstraints (value: Uint8Array): BasicConstraints | undefined {
  const children = childrenWith(one(value), 0x30)
  let at = 0
  const ca = children[at]?.tag === 0x01 ? children[at++]!.content.some((byte) => byte !== 0) : false
  const length = children[at]?.tag === 0x02 ? children[at++] : undefined
  if (at < children.length) return undefined
  return { ca, hasPathLength: length !== undefined, pathLengthNegative: length !== undefined && length.content.length > 0 && (length.content[0]! & 0x80) !== 0 }
}

/**
 * The bits of a `KeyUsage` as OpenSSL's `ex_kusage` holds them: the first byte, and the second above it, each as the
 * BIT STRING reader leaves it, which clears the unused bits of the last byte.
 */
function decodeKeyUsage (value: Uint8Array): number | undefined {
  const element = one(value)
  if (element.tag !== 0x03 || element.content.length === 0 || element.content[0]! > 7) return undefined
  const data = Uint8Array.from(element.content.subarray(1))
  if (data.length > 0) data[data.length - 1]! &= (0xff << element.content[0]!) & 0xff
  return (data[0] ?? 0) | ((data[1] ?? 0) << 8)
}

function decodeOids (value: Uint8Array): string[] | undefined {
  const out: string[] = []
  for (const element of childrenWith(one(value), 0x30)) {
    if (element.tag !== 0x06) return undefined
    out.push(objectIdOf({ tag: element.tag, content: element.content }))
  }
  return out
}

const decodeOctets = (value: Uint8Array): Uint8Array | undefined => { const element = one(value); return element.tag === 0x04 ? element.content : undefined }

export interface AuthorityKeyIdentifier { keyId?: Uint8Array, issuer?: GeneralName[], serial?: Uint8Array }

function decodeAuthorityKeyIdentifier (value: Uint8Array): AuthorityKeyIdentifier | undefined {
  const out: AuthorityKeyIdentifier = {}
  for (const element of childrenWith(one(value), 0x30)) {
    if (element.tag === 0x80) out.keyId = element.content
    else if (element.tag === 0xa1) out.issuer = elementsIn(element.content).map(parseGeneralName)
    else if (element.tag === 0x82) out.serial = element.content
    else return undefined
  }
  return out
}

/** Whether `elements` are the children of one of `tags`, each holding what `inside` accepts. */
const only = (elements: Element[], tags: number[], inside: (element: Element) => boolean = () => true): boolean => elements.every((element) => tags.includes(element.tag) && inside(element))

const generalNames = (element: Element): boolean => { elementsIn(element.content).forEach(parseGeneralName); return true }

/**
 * The extensions OpenSSL decodes while caching a certificate's extensions, though nothing here reads their content: a
 * certificate whose copy does not decode is invalid. Each decoder checks the structure the ASN.1 template spells out.
 */
const DECODERS: Record<string, (value: Uint8Array) => true | undefined> = {
  [EXTENSIONS.proxyCertInfo]: (value) => {
    const children = childrenWith(one(value), 0x30)
    const policy = children[children.length - 1]
    const [language, text, ...more] = policy === undefined || policy.tag !== 0x30 ? [] : elementsIn(policy.content)
    return children.length <= 2 && (children.length === 1 || children[0]!.tag === 0x02) && language?.tag === 0x06 && (text === undefined || text.tag === 0x04) && more.length === 0 ? true : undefined
  },
  [EXTENSIONS.nsCertType]: (value) => { const element = one(value); return element.tag === 0x03 && element.content.length > 0 && element.content[0]! <= 7 ? true : undefined },
  [EXTENSIONS.nameConstraints]: (value) => only(childrenWith(one(value), 0x30), [0xa0, 0xa1], (list) => only(elementsIn(list.content), [0x30], (subtree) => {
    const [base, ...rest] = elementsIn(subtree.content)
    if (base === undefined) return false
    parseGeneralName(base)
    return only(rest, [0x80, 0x81])
  })) ? true : undefined,
  [EXTENSIONS.crlDistributionPoints]: (value) => only(childrenWith(one(value), 0x30), [0x30], (point) => only(elementsIn(point.content), [0xa0, 0x81, 0xa2], (field) => {
    if (field.tag === 0xa2) return generalNames(field)
    return field.tag !== 0xa0 || only(elementsIn(field.content), [0xa0, 0xa1], (name) => name.tag === 0xa1 || generalNames(name))
  })) ? true : undefined,
  [EXTENSIONS.ipAddressBlocks]: (value) => only(childrenWith(one(value), 0x30), [0x30], (family) => elementsIn(family.content)[0]?.tag === 0x04) ? true : undefined,
  [EXTENSIONS.autonomousSystemIds]: (value) => only(childrenWith(one(value), 0x30), [0xa0, 0xa1]) ? true : undefined
}

/** What the certificate says about itself that decides what it may do, with whether an extension of it is unusable. */
export interface Profile {
  invalid: boolean
  /** Why a question that depends on every extension cannot be answered, where one is in a form this build cannot judge. */
  undecided: string | undefined
  basicConstraints: Lookup<BasicConstraints>
  keyUsage: Lookup<number>
  extendedKeyUsage: Lookup<string[]>
  subjectKeyIdentifier: Lookup<Uint8Array>
  authorityKeyIdentifier: Lookup<AuthorityKeyIdentifier>
  alternativeNames: Lookup<GeneralName[]>
  /** Whether the certificate carries a proxy certificate information extension that decodes (`EXFLAG_PROXY`). */
  proxy: boolean
}

const DIGITAL_SIGNATURE = 0x0080
const KEY_CERT_SIGN = 0x0004
const ISSUER_ALTERNATIVE_NAME = '2.5.29.18'

export function profileOf (certificate: Certificate): Profile {
  const { extensions } = certificate
  const basicConstraints = lookup(extensions, EXTENSIONS.basicConstraints, decodeBasicConstraints)
  const keyUsage = lookup(extensions, EXTENSIONS.keyUsage, decodeKeyUsage)
  const extendedKeyUsage = lookup(extensions, EXTENSIONS.extendedKeyUsage, decodeOids)
  const subjectKeyIdentifier = lookup(extensions, EXTENSIONS.subjectKeyIdentifier, decodeOctets)
  const authorityKeyIdentifier = lookup(extensions, EXTENSIONS.authorityKeyIdentifier, decodeAuthorityKeyIdentifier)
  const alternativeNames = lookup(extensions, EXTENSIONS.subjectAltName, parseGeneralNames)
  const checked = [EXTENSIONS.proxyCertInfo, EXTENSIONS.nsCertType, EXTENSIONS.nameConstraints, EXTENSIONS.crlDistributionPoints, EXTENSIONS.ipAddressBlocks, EXTENSIONS.autonomousSystemIds].map((oid) => lookup(extensions, oid, DECODERS[oid]!))
  const looked = [basicConstraints, keyUsage, extendedKeyUsage, subjectKeyIdentifier, authorityKeyIdentifier, alternativeNames, ...checked]
  const proxy = checked[0]!.state === 'ok'
  const present = (oid: string): boolean => firstExtension(extensions, oid) !== undefined
  // A proxy certificate is not a CA and names nothing else (`x509v3_cache_extensions`); a key usage with no bit set is invalid (RFC 5280, 4.2.1.3).
  const proxyBroken = proxy && ((basicConstraints.state === 'ok' && basicConstraints.value.ca) || present(EXTENSIONS.subjectAltName) || present(ISSUER_ALTERNATIVE_NAME))
  const invalid = looked.some((found) => found.state === 'invalid') || (basicConstraints.state === 'ok' && basicConstraints.value.pathLengthNegative) || proxyBroken || (keyUsage.state === 'ok' && keyUsage.value === 0)
  const undecided = looked.find((found): found is { state: 'undecided', reason: string } => found.state === 'undecided')?.reason
  return { invalid, undecided, basicConstraints, keyUsage, extendedKeyUsage, subjectKeyIdentifier, authorityKeyIdentifier, alternativeNames, proxy }
}

/** `ku_reject`: whether the key usage, where the certificate has one, leaves out `usage`. */
const rejects = (profile: Profile, usage: number): boolean => profile.keyUsage.state === 'ok' && (profile.keyUsage.value & usage) === 0

/** Whether the key usage, where the certificate has one, leaves out signing certificates. */
export const rejectsCertificateSigning = (profile: Profile): boolean => rejects(profile, KEY_CERT_SIGN)

/**
 * `ossl_x509_signing_allowed`: whether `issuer`'s key usage lets it sign `subject`. A proxy certificate is signed with
 * the digitalSignature bit, any other certificate with keyCertSign.
 */
export const mayIssue = (issuer: Profile, subject: Profile): boolean => !rejects(issuer, subject.proxy ? DIGITAL_SIGNATURE : KEY_CERT_SIGN)

/** `X509_check_ca(certificate) === 1`. */
export const isCertificateAuthority = (profile: Profile): boolean =>
  !profile.invalid && profile.basicConstraints.state === 'ok' && profile.basicConstraints.value.ca && !rejectsCertificateSigning(profile)
