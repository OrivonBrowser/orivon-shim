// Which certificates `checkIssued` and `ca` call issued and authorities, against Node's answers (OpenSSL's
// `X509_check_issued` and `X509_check_ca`): the signature algorithm of the subject against the type of the issuer's key,
// an issuer key that does not decode, the rules for proxy certificates, and a key usage with no bit set. Where the answer
// rests on a key this build cannot read, the page refuses by name and Node answers: that is the only difference allowed,
// and never the other way, a true where Node says false.

import { describe, expect, it } from 'vitest'
import * as nodeCrypto from 'node:crypto'
import * as M from './support/x509-maker.js'
import { type CertificateClass, nodeX509, outcome, pageX509 } from './support/x509-compare.js'
import { EC_SPKI, extensionOf, extensionsField, nameOf, rawCertificate } from './support/x509-raw.js'

const generate = nodeCrypto.generateKeyPairSync as unknown as (type: string, options?: object) => nodeCrypto.KeyPairKeyObjectResult
const spkiOf = (key: nodeCrypto.KeyObject): Uint8Array => Uint8Array.from(key.export({ type: 'spki', format: 'der' }))

/** The issuers' public keys, by the name the tests use for them; the first four are the types this build reads. */
const KEYS: Record<string, Uint8Array> = {
  rsa: spkiOf(generate('rsa', { modulusLength: 1024 }).publicKey),
  'rsa-pss': spkiOf(generate('rsa-pss', { modulusLength: 1024 }).publicKey),
  ec: EC_SPKI,
  ed25519: spkiOf(generate('ed25519').publicKey),
  ed448: spkiOf(generate('ed448').publicKey),
  x25519: spkiOf(generate('x25519').publicKey),
  dsa: spkiOf(generate('dsa', { modulusLength: 1024, divisorLength: 160 }).publicKey),
  'ml-dsa-44': spkiOf(generate('ml-dsa-44').publicKey),
  'slh-dsa-sha2-128s': spkiOf(generate('slh-dsa-sha2-128s').publicKey),
  'ec-sm2': spkiOf(generate('ec', { namedCurve: 'SM2' }).publicKey),
  'ec-brainpool': spkiOf(generate('ec', { namedCurve: 'brainpoolP256r1' }).publicKey)
}

const CA = nameOf('CA')
const issuerOf = (spki: Uint8Array, extensions: Uint8Array[] = []): Uint8Array => rawCertificate({ subject: CA, issuer: CA, spki, tail: extensions.length === 0 ? [] : extensionsField(...extensions) })
const subjectOf = (algorithm: Uint8Array, extensions: Uint8Array[] = []): Uint8Array => rawCertificate({ algorithm, subject: nameOf('leaf'), issuer: CA, tail: extensions.length === 0 ? [] : extensionsField(...extensions) })
const algorithmOf = (oid: string): Uint8Array => M.seq(M.oid(oid))

/** What Node and the page answer to `subject.checkIssued(issuer)`. */
const issued = (Certificate: CertificateClass, subject: Uint8Array, issuer: Uint8Array): ReturnType<typeof outcome> => outcome(() => new Certificate(subject).checkIssued(new Certificate(issuer)))

/** The page's answer is Node's, or it refuses by name where Node answers true: never a true that Node does not give. */
function agrees (page: ReturnType<typeof outcome>, node: ReturnType<typeof outcome>): boolean {
  if (JSON.stringify(page) === JSON.stringify(node)) return true
  return page.threw?.['constructor'] === 'OrivonShimError' && node.returned === true
}

const explain = (label: string, page: unknown, node: unknown): string => `${label}: page ${JSON.stringify(page)}, node ${JSON.stringify(node)}`

describe('the signature algorithm against the issuer\'s key', () => {
  const SIGNATURES: string[] = [
    // OpenSSL's table of signature algorithms
    '1.2.840.113549.1.1.2', '1.2.840.113549.1.1.3', '1.2.840.113549.1.1.4', '1.2.840.113549.1.1.5', '1.2.840.113549.1.1.10', '1.2.840.113549.1.1.11', '1.2.840.113549.1.1.12', '1.2.840.113549.1.1.13',
    '1.2.840.113549.1.1.14', '1.3.14.3.2.3', '1.3.14.3.2.15', '1.3.14.3.2.29', '1.3.36.3.3.1.2', '2.5.8.3.100', '2.16.840.1.101.3.4.3.13', '2.16.840.1.101.3.4.3.16',
    '1.2.840.10040.4.3', '1.3.14.3.2.13', '1.3.14.3.2.27', '2.16.840.1.101.3.4.3.1', '2.16.840.1.101.3.4.3.2',
    '1.2.840.10045.4.1', '1.2.840.10045.4.2', '1.2.840.10045.4.3', '1.2.840.10045.4.3.1', '1.2.840.10045.4.3.2', '1.2.840.10045.4.3.3', '1.2.840.10045.4.3.4', '2.16.840.1.101.3.4.3.9', '2.16.840.1.101.3.4.3.12',
    '1.2.156.10197.1.501', '1.3.101.112', '1.3.101.113', '2.16.840.1.101.3.4.3.17', '2.16.840.1.101.3.4.3.18', '2.16.840.1.101.3.4.3.20', '2.16.840.1.101.3.4.3.21',
    // identifiers it does not list, some of them OpenSSL objects that name a signature, one a key
    '1.2.840.113549.1.1.15', '1.2.840.113549.1.1.16', '1.2.156.10197.1.504', '2.16.840.1.101.3.4.3.3', '2.16.840.1.101.3.4.3.5', '2.16.840.1.101.3.4.3.32', '2.16.840.1.101.3.4.3.35',
    '1.2.840.113549.1.1.1', '1.2.840.10045.2.1', '1.3.101.110', '1.2.643.7.1.1.3.2', '1.2.643.2.2.3', '1.2.3.4', '1.3.14.7.2.3.1'
  ]
  const cases = SIGNATURES.flatMap((oid) => Object.keys(KEYS).map((key): [string, string, string] => [`${oid} against ${key}`, oid, key]))
  it('is Node\'s for every signature algorithm of the table and every type of issuer key', () => {
    const disagreements: string[] = []
    let answered = 0
    for (const [label, oid, key] of cases) {
      const subject = subjectOf(algorithmOf(oid))
      const issuer = issuerOf(KEYS[key]!)
      const page = issued(pageX509, subject, issuer)
      const node = issued(nodeX509, subject, issuer)
      if (!agrees(page, node)) disagreements.push(explain(label, page, node))
      if (page.returned !== undefined) answered++
    }
    expect(disagreements).toEqual([])
    // The page answers, rather than refuses, for the types it reads.
    expect(answered).toBeGreaterThan(cases.length * 0.7)
  })

  it('answers true for a signature algorithm and the key type it names, for the types this build reads', () => {
    for (const [oid, key] of [['1.2.840.113549.1.1.11', 'rsa'], ['1.2.840.113549.1.1.10', 'rsa'], ['1.2.840.113549.1.1.10', 'rsa-pss'], ['1.2.840.10045.4.3.2', 'ec'], ['1.3.101.112', 'ed25519']] as const) {
      expect(issued(pageX509, subjectOf(algorithmOf(oid)), issuerOf(KEYS[key]!)), `${oid} ${key}`).toEqual({ returned: true })
    }
  })

  it('answers false for an algorithm the table does not list, whatever the issuer\'s key', () => {
    for (const oid of ['1.2.3.4', '1.2.840.113549.1.1.15', '2.16.840.1.101.3.4.3.32']) {
      for (const key of ['rsa', 'ec', 'ed25519']) expect(issued(pageX509, subjectOf(algorithmOf(oid)), issuerOf(KEYS[key]!)), `${oid} ${key}`).toEqual({ returned: false })
    }
  })

  it('refuses by name, and does not guess, where it cannot read the issuer\'s key', () => {
    for (const [oid, key] of [['1.3.101.113', 'ed448'], ['2.16.840.1.101.3.4.3.17', 'ml-dsa-44'], ['1.2.840.10040.4.3', 'dsa'], ['1.2.840.10045.4.3.2', 'ec-brainpool']] as const) {
      const answer = issued(pageX509, subjectOf(algorithmOf(oid)), issuerOf(KEYS[key]!))
      expect(answer.threw?.['constructor'], `${oid} ${key}`).toBe('OrivonShimError')
    }
  })
})

describe('an issuer key that does not decode', () => {
  const bitsOf = (spki: Uint8Array): Uint8Array => {
    const outer = spki.subarray(spki[1]! & 0x80 ? 2 + (spki[1]! & 0x7f) : 2)
    const algorithmLength = 2 + outer[1]!
    const rest = outer.subarray(algorithmLength)
    const body = rest.subarray(rest[1]! & 0x80 ? 2 + (rest[1]! & 0x7f) : 2)
    return body.subarray(1)
  }
  const rsaBits = bitsOf(KEYS.rsa!)
  const ecPoint = bitsOf(KEYS.ec!)
  const edPoint = bitsOf(KEYS.ed25519!)
  const alg = (oid: string, ...parameters: Uint8Array[]): Uint8Array => M.seq(M.oid(oid), ...parameters)
  const info = (algorithm: Uint8Array, bits: Uint8Array, unused = 0): Uint8Array => M.seq(algorithm, M.bits(bits, unused))
  const RSA = '1.2.840.113549.1.1.1'
  const P256 = M.oid('1.2.840.10045.3.1.7')
  const flipped = (bytes: Uint8Array, at: number): Uint8Array => Uint8Array.from(bytes, (byte, index) => index === at ? byte ^ 1 : byte)
  const SIGNING = { rsa: '1.2.840.113549.1.1.11', pss: '1.2.840.113549.1.1.10', ec: '1.2.840.10045.4.3.2', ed25519: '1.3.101.112' }

  // [label, signing algorithm, SubjectPublicKeyInfo, whether the page refuses by name, as it cannot read what OpenSSL may]
  const cases: Array<[string, string, Uint8Array, boolean?]> = [
    ['an RSA key', SIGNING.rsa, info(alg(RSA, M.nul()), rsaBits)],
    ['an RSA key with no parameters', SIGNING.rsa, info(alg(RSA), rsaBits)],
    ['an RSA key with parameters that are not NULL', SIGNING.rsa, info(alg(RSA, M.octets(Uint8Array.of(1))), rsaBits)],
    ['an RSA key whose bits are junk', SIGNING.rsa, info(alg(RSA, M.nul()), Uint8Array.of(1, 2, 3))],
    ['an RSA key with no bits', SIGNING.rsa, info(alg(RSA, M.nul()), Uint8Array.of())],
    ['an RSA key with a modulus and nothing else', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.int(0x1234567n)))],
    ['an RSA key of three integers', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.int(0x1234567n), M.int(65537n), M.int(1n)))],
    ['an RSA key with a modulus padded with zeros', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.der(0x02, Uint8Array.of(0, 0, 1)), M.int(65537n)))],
    ['an RSA key with a modulus with no content', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.der(0x02), M.int(65537n)))],
    ['an RSA key with a modulus that is not an INTEGER', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.der(0x04, Uint8Array.of(1, 2)), M.int(65537n)))],
    ['an RSA key with a modulus written as a constructed INTEGER', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.der(0x22, Uint8Array.of(1, 2)), M.int(65537n)))],
    ['an RSA key with its integers in a SET', SIGNING.rsa, info(alg(RSA, M.nul()), M.der(0x31, M.int(0x1234567n), M.int(65537n)))],
    ['an RSA key of an indefinite SEQUENCE', SIGNING.rsa, info(alg(RSA, M.nul()), Uint8Array.from([0x30, 0x80, ...M.int(0x1234567n), ...M.int(65537n), 0, 0]))],
    ['an RSA key whose lengths are written in the long form', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(Uint8Array.from([2, 0x82, 0, 3, 1, 2, 3]), M.int(65537n)))],
    ['an RSA key with a zero modulus', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.int(0n), M.int(65537n)))],
    ['an RSA key with a zero exponent', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.int(0x1234567n), M.int(0n)))],
    ['an RSA key with a negative modulus', SIGNING.rsa, info(alg(RSA, M.nul()), M.seq(M.int(-5n), M.int(65537n)))],
    ['an RSA key with bytes after the key', SIGNING.rsa, info(alg(RSA, M.nul()), Uint8Array.from([...rsaBits, 0, 0]))],
    ['an RSA key with a bit string of unused bits', SIGNING.rsa, info(alg(RSA, M.nul()), rsaBits, 3)],
    ['an RSA key and a signature with an RSA-PSS identifier', SIGNING.pss, info(alg(RSA, M.nul()), rsaBits)],
    ['an RSA-PSS key whose parameters name a hash that does not exist', SIGNING.pss, info(alg('1.2.840.113549.1.1.10', M.seq(M.ctx(0, M.seq(M.oid('1.2.3.4'), M.nul())))), rsaBits), true],
    ['an RSA-PSS key with parameters that are NULL', SIGNING.pss, info(alg('1.2.840.113549.1.1.10', M.nul()), rsaBits)],
    ['an RSA-PSS key with empty parameters', SIGNING.pss, info(alg('1.2.840.113549.1.1.10', M.seq()), rsaBits)],
    ['an elliptic curve key', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), ecPoint)],
    ['an elliptic curve key whose point is off the curve', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), flipped(ecPoint, 40))],
    ['an elliptic curve key whose point is short', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), ecPoint.subarray(0, 64))],
    ['an elliptic curve key whose point is long', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), Uint8Array.from([...ecPoint, 0]))],
    ['an elliptic curve key whose point is the infinity', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), Uint8Array.of(0))],
    ['an elliptic curve key whose point is of an unknown form', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), Uint8Array.from([5, ...ecPoint.subarray(1)]))],
    ['an elliptic curve key with a curve that is NULL', SIGNING.ec, info(alg('1.2.840.10045.2.1', M.nul()), ecPoint)],
    ['an elliptic curve key with no curve', SIGNING.ec, info(alg('1.2.840.10045.2.1'), ecPoint)],
    ['an elliptic curve key of an unknown curve', SIGNING.ec, info(alg('1.2.840.10045.2.1', M.oid('1.2.3.4')), ecPoint), true],
    ['an elliptic curve key of a curve this build lacks and a point not on it', SIGNING.ec, info(alg('1.2.840.10045.2.1', M.oid('1.2.840.10045.3.1.1')), ecPoint), true],
    ['an elliptic curve key with a compressed point', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), Uint8Array.from([2 + (ecPoint[64]! & 1), ...ecPoint.subarray(1, 33)]))],
    ['an elliptic curve key with a hybrid point', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), Uint8Array.from([6 + (ecPoint[64]! & 1), ...ecPoint.subarray(1)]))],
    ['an elliptic curve key with a hybrid point of the wrong parity', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), Uint8Array.from([7 - (ecPoint[64]! & 1), ...ecPoint.subarray(1)]))],
    ['an elliptic curve key whose bit string has unused bits', SIGNING.ec, info(alg('1.2.840.10045.2.1', P256), ecPoint, 4)],
    ['an elliptic curve key of the SM2 curve and an ECDSA signature', SIGNING.ec, info(alg('1.2.840.10045.2.1', M.oid('1.2.156.10197.1.301')), ecPoint)],
    ['an elliptic curve key of explicit parameters', SIGNING.ec, info(alg('1.2.840.10045.2.1', M.seq(M.int(1n))), ecPoint), true],
    ['an Ed25519 key', SIGNING.ed25519, info(alg('1.3.101.112'), edPoint)],
    ['an Ed25519 key one byte short', SIGNING.ed25519, info(alg('1.3.101.112'), edPoint.subarray(0, 31))],
    ['an Ed25519 key one byte long', SIGNING.ed25519, info(alg('1.3.101.112'), Uint8Array.from([...edPoint, 0]))],
    ['an Ed25519 key with NULL parameters', SIGNING.ed25519, info(alg('1.3.101.112', M.nul()), edPoint)],
    ['an Ed25519 key with empty parameters', SIGNING.ed25519, info(alg('1.3.101.112', M.seq()), edPoint)],
    ['a key of an algorithm nothing knows', SIGNING.rsa, info(alg('1.2.3.4', M.nul()), rsaBits)],
    ['an RSA signature and a key that is an Ed25519 key', SIGNING.rsa, info(alg('1.3.101.112'), edPoint)]
  ]
  it.each(cases)('is Node\'s for %s', (label, signing, spki, refuses) => {
    const subject = subjectOf(algorithmOf(signing))
    const issuer = issuerOf(spki)
    const page = issued(pageX509, subject, issuer)
    const node = issued(nodeX509, subject, issuer)
    if (refuses === true) expect(page.threw?.['constructor'], label).toBe('OrivonShimError')
    else expect(page, label).toEqual(node)
  })
})

const fromSpec = (extension: M.Extension): Uint8Array => extensionOf(extension.oid, extension.value, extension.critical)
const CONSTRAINTS_CA = fromSpec(M.basicConstraints(true))
const PROXY = extensionOf('1.3.6.1.5.5.7.1.14', M.seq(M.seq(M.oid('1.3.6.1.5.5.7.21.1'))), true)
const usage = (...hex: number[]): Uint8Array => extensionOf('2.5.29.15', Uint8Array.from(M.bits(Uint8Array.from(hex.slice(1)), hex[0]!)), true)

describe('proxy certificates', () => {
  const signed = (bits: number[]): Uint8Array => fromSpec(M.keyUsage(bits))
  const cases: Array<[string, Uint8Array[], Uint8Array[]]> = [
    ['a proxy under an issuer that may only sign certificates', [PROXY], [CONSTRAINTS_CA, signed([5])]],
    ['a proxy under an issuer that may only sign digitally', [PROXY], [CONSTRAINTS_CA, signed([0])]],
    ['a proxy under an issuer that may do both', [PROXY], [CONSTRAINTS_CA, signed([0, 5])]],
    ['a proxy under an issuer with no key usage', [PROXY], [CONSTRAINTS_CA]],
    ['a proxy under an issuer with another key usage', [PROXY], [signed([2])]],
    ['a certificate that is no proxy under an issuer that may only sign digitally', [], [CONSTRAINTS_CA, signed([0])]],
    ['a certificate that is no proxy under an issuer that may only sign certificates', [], [CONSTRAINTS_CA, signed([5])]],
    ['a proxy that is not critical', [extensionOf('1.3.6.1.5.5.7.1.14', M.seq(M.seq(M.oid('1.3.6.1.5.5.7.21.1'))), false)], [signed([0])]],
    ['a proxy with a path length and a policy', [extensionOf('1.3.6.1.5.5.7.1.14', M.seq(M.int(3n), M.seq(M.oid('1.3.6.1.5.5.7.21.1'), M.octets(Uint8Array.of(1, 2)))), true)], [signed([0])]],
    ['a proxy with a subject alternative name', [PROXY, fromSpec(M.subjectAltName([{ dns: 'a.com' }]))], [signed([0])]],
    ['a proxy with an issuer alternative name', [PROXY, extensionOf('2.5.29.18', M.seq(M.generalName({ dns: 'a.com' })))], [signed([0])]],
    ['a proxy that is also a CA', [PROXY, CONSTRAINTS_CA], [signed([0])]],
    ['a proxy with basic constraints that say it is no CA', [PROXY, fromSpec(M.basicConstraints(false))], [signed([0])]],
    ['an issuer that is a proxy', [], [PROXY]],
    ['an issuer that is a proxy and a CA', [], [PROXY, CONSTRAINTS_CA]],
    ['an issuer that is a proxy with a subject alternative name', [], [PROXY, fromSpec(M.subjectAltName([{ dns: 'a.com' }]))]],
    ['an issuer that is a proxy and may sign certificates', [], [PROXY, signed([5])]]
  ]
  it.each(cases)('is Node\'s for %s', (_label, subjectExtensions, issuerExtensions) => {
    const subject = subjectOf(algorithmOf('1.2.840.10045.4.3.2'), subjectExtensions)
    const issuer = issuerOf(KEYS.ec!, issuerExtensions)
    expect(issued(pageX509, subject, issuer)).toEqual(issued(nodeX509, subject, issuer))
    for (const der of [subject, issuer]) {
      const answers = (Certificate: CertificateClass): unknown => outcome(() => new Certificate(der).ca)
      expect(answers(pageX509)).toEqual(answers(nodeX509))
    }
  })

  it('does not count a certificate with proxy information as a CA', () => {
    const der = issuerOf(KEYS.ec!, [PROXY, CONSTRAINTS_CA])
    expect(new pageX509(der).ca).toBe(false)
    expect(new nodeX509(der).ca).toBe(false)
  })
})

describe('a key usage with no bit set', () => {
  // The unused-bits count first, then the bytes of the bit string.
  const usages: Array<[string, number[]]> = [
    ['no bytes', [0]], ['no bytes and unused bits', [3]], ['one zero byte', [0, 0]], ['one zero byte with unused bits', [7, 0]], ['two zero bytes', [0, 0, 0]],
    ['a bit that the unused bits cover (keyCertSign with three unused)', [3, 0x04]], ['a bit that the unused bits cover (keyCertSign with seven unused)', [7, 0x04]],
    ['a bit that the unused bits leave (keyCertSign with two unused)', [2, 0x04]], ['digitalSignature only', [7, 0x80]], ['digitalSignature with one unused bit', [1, 0x80]],
    ['only the second byte (decipherOnly)', [7, 0x00, 0x80]], ['only a bit the second byte\'s unused bits cover', [7, 0x00, 0x40]], ['three bytes', [0, 0x04, 0x00, 0xff]], ['keyCertSign and crlSign', [1, 0x06]]
  ]
  it.each(usages)('is Node\'s for %s', (_label, bytes) => {
    for (const extensions of [[CONSTRAINTS_CA, usage(...bytes)], [usage(...bytes)]]) {
      const issuer = issuerOf(KEYS.ec!, extensions)
      const subject = subjectOf(algorithmOf('1.2.840.10045.4.3.2'))
      const leaf = subjectOf(algorithmOf('1.2.840.10045.4.3.2'), [usage(...bytes)])
      expect(issued(pageX509, subject, issuer)).toEqual(issued(nodeX509, subject, issuer))
      expect(issued(pageX509, leaf, issuerOf(KEYS.ec!, [CONSTRAINTS_CA]))).toEqual(issued(nodeX509, leaf, issuerOf(KEYS.ec!, [CONSTRAINTS_CA])))
      for (const der of [issuer, leaf]) {
        const answers = (Certificate: CertificateClass): unknown => outcome(() => new Certificate(der).ca)
        expect(answers(pageX509)).toEqual(answers(nodeX509))
      }
    }
  })
})

describe('mutated certificates', () => {
  const ec = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const base = M.makeCertificate({
    signer: ec.privateKey,
    signature: 'ecdsa-sha256',
    subject: [{ oid: '2.5.4.3', value: 'victim.com' }, { oid: '1.2.840.113549.1.9.1', kind: 'ia5', value: 'v@victim.com' }],
    extensions: [M.subjectAltName([{ dns: 'a.com' }, { dns: '*.w.com' }, { email: 'e@a.com' }, { ip: Uint8Array.of(1, 2, 3, 4) }]), M.basicConstraints(true), M.keyUsage([5, 6]),
      M.authorityKeyIdentifier({ keyId: Uint8Array.of(1, 2, 3) }), M.subjectKeyIdentifier(Uint8Array.of(1, 2, 3))]
  }).der
  const baseNode = new nodeX509(base)
  const basePage = new pageX509(base)
  const TAGS = [0x00, 0x80, 0x81, 0xff, 0x30, 0xa0, 0x82, 0xa2, 0x04, 0x24]

  // Each question of a mutated certificate `c`, as a function of the certificate class and `c`; the issuer is the unmutated one, the mutated one, and the unmutated one as the subject.
  const questions: Array<[string, (c: Record<string, any>, issuer: Record<string, any>) => unknown]> = [ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['checkHost victim.com', (c) => c.checkHost('victim.com')], ['checkHost a.com', (c) => c.checkHost('a.com')], ['checkHost x.w.com', (c) => c.checkHost('x.w.com')],
    ['checkEmail e@a.com', (c) => c.checkEmail('e@a.com')], ['checkEmail v@victim.com', (c) => c.checkEmail('v@victim.com')], ['checkIP 1.2.3.4', (c) => c.checkIP('1.2.3.4')],
    ['ca', (c) => c.ca], ['checkIssued(base)', (c, issuer) => c.checkIssued(issuer)], ['checkIssued(itself)', (c) => c.checkIssued(c)], ['base.checkIssued(c)', (c, issuer) => issuer.checkIssued(c)]
  ]

  it.each([7, 8, 9])('never answers true where Node does not (seed %d)', (seed) => {
    let state = seed
    const rand = (below: number): number => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state % below }
    const failures: string[] = []
    let both = 0
    let refusals = 0
    for (let count = 0; count < 700; count++) {
      const bytes = Uint8Array.from(base)
      for (let edits = 1 + rand(3); edits > 0; edits--) {
        const at = rand(bytes.length)
        const kind = rand(4)
        if (kind === 0) bytes[at] = rand(256)
        else if (kind === 1) bytes[at]! ^= 1 << rand(8)
        else if (kind === 2) bytes[at] = TAGS[rand(TAGS.length)]!
        else bytes[at] = (bytes[at]! + 1) & 0xff
      }
      const made = (Certificate: CertificateClass): Record<string, unknown> | undefined => { try { return new Certificate(bytes) } catch { return undefined } }
      const node = made(nodeX509)
      const page = made(pageX509)
      if (node === undefined || page === undefined) continue
      both++
      for (const [label, ask] of questions) {
        const fromPage = outcome(() => ask(page, basePage))
        const fromNode = outcome(() => ask(node, baseNode))
        if (JSON.stringify(fromPage) === JSON.stringify(fromNode)) continue
        if (fromPage.threw?.['constructor'] === 'OrivonShimError') { refusals++; continue }
        failures.push(`${label} #${count} ${Buffer.from(bytes).toString('hex').slice(0, 40)}: page ${JSON.stringify(fromPage)} node ${JSON.stringify(fromNode)}`)
      }
    }
    expect(failures.slice(0, 5)).toEqual([])
    // A fuzz that reads nothing proves nothing.
    expect(both).toBeGreaterThan(150)
    expect(refusals).toBeLessThan(both)
  })
})
