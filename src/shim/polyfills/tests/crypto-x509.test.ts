// `crypto.X509Certificate` of the page held to Node's own: the certificates Node trusts (`tls.rootCertificates`) and
// certificates made byte by byte (support/x509-maker.ts) are read by both, and every property, text form and answer is
// the same, or fails with the same class, code and message.

import * as nodeCrypto from 'node:crypto'
import { rootCertificates } from 'node:tls'
import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'
import { nameObject } from '../crypto-x509-name.js'
import * as M from './support/x509-maker.js'
import { PROPERTIES, nodeX509, outcome, pageX509, snapshot } from './support/x509-compare.js'

const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const ec = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const ed = nodeCrypto.generateKeyPairSync('ed25519')
const CN = '2.5.4.3'

const make = (spec: Partial<M.CertificateSpec> = {}): M.MadeCertificate => M.makeCertificate({ signer: ec.privateKey, signature: 'ecdsa-sha256', ...spec })

/** One certificate read by both classes: the whole snapshot of properties must agree. */
function sameSnapshot (label: string, input: () => unknown): void {
  it(label, () => {
    // One input for both classes: a signature may be randomised, so making it twice would make two certificates.
    const given = input()
    const pageOutcome = outcome(() => snapshot(new pageX509(given)))
    const nodeOutcome = outcome(() => snapshot(new nodeX509(given)))
    expect(pageOutcome).toEqual(nodeOutcome)
  })
}

describe('the certificates Node trusts', () => {
  it('has the same properties, forms and legacy object for every one of them', () => {
    expect(rootCertificates.length).toBeGreaterThan(100)
    const differing: string[] = []
    for (const pem of rootCertificates) {
      const pageSnapshot = outcome(() => snapshot(new pageX509(pem)))
      const nodeSnapshot = outcome(() => snapshot(new nodeX509(pem)))
      try { expect(pageSnapshot).toEqual(nodeSnapshot) } catch (error) {
        differing.push(`${new nodeX509(pem).subject as string}: ${(error as Error).message.split('\n').slice(0, 30).join('\n')}`)
      }
    }
    expect(differing.slice(0, 3)).toEqual([])
    expect(differing.length).toBe(0)
  })

  it('verifies each root against its own key, and checks it was issued by itself', () => {
    const differing: string[] = []
    for (const pem of rootCertificates) {
      const nodeCert = new nodeCrypto.X509Certificate(pem)
      const pageCert = new pageX509(pem) as unknown as nodeCrypto.X509Certificate
      const key = outcome(() => nodeCert.publicKey.export({ type: 'spki', format: 'pem' }))
      const pagePublic = page.createPublicKey(key.returned as string) as unknown as nodeCrypto.KeyObject
      const expected = [nodeCert.verify(nodeCert.publicKey), nodeCert.checkIssued(nodeCert)]
      let actual: unknown
      try { actual = [pageCert.verify(pagePublic), pageCert.checkIssued(pageCert)] } catch (error) { actual = (error as Error).message }
      if (JSON.stringify(actual) !== JSON.stringify(expected)) differing.push(`${nodeCert.subject}: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`)
    }
    expect(differing).toEqual([])
  })
})

describe('names', () => {
  const kinds: M.StringKind[] = ['utf8', 'printable', 'ia5', 'teletex', 'bmp', 'universal', 'numeric']
  for (const kind of kinds) {
    sameSnapshot(`a ${kind} string with escapes and non-ASCII text`, () => make({ subject: [{ oid: CN, kind, value: kind === 'utf8' || kind === 'bmp' || kind === 'universal' ? 'Aé€ ,+"\\<>;#=\n\u0001\u007f\u0080 z' : 'A\u00e9? ,+"\\<>;#=\n\u0001\u007f z' }] }).der)
  }
  sameSnapshot('astral characters in UTF-8 and UniversalString', () => make({ subject: [{ oid: CN, kind: 'universal', value: 'a\u{1F600}b' }, { oid: '2.5.4.10', kind: 'utf8', value: 'a\u{1F600}b' }] }).der)
  sameSnapshot('a leading hash, a trailing space, a lone space, an empty value', () => make({ subject: [{ oid: CN, value: '#abc' }, { oid: '2.5.4.10', value: 'abc ' }, { oid: '2.5.4.11', value: ' ' }, { oid: '2.5.4.7', value: '' }, { oid: '2.5.4.8', value: '#' }] }).der)
  sameSnapshot('quotes and apostrophes', () => make({ subject: [{ oid: CN, value: 'it\'s "q"' }] }).der)
  sameSnapshot('a multi-valued RDN and repeated attributes', () => make({ subject: [[{ oid: CN, value: 'a' }, { oid: '2.5.4.11', value: 'b' }], { oid: '2.5.4.10', value: 'c' }, { oid: '2.5.4.11', value: 'd' }, { oid: '2.5.4.11', value: 'e' }] }).der)
  sameSnapshot('an empty name', () => make({ subject: [], issuer: [] }).der)
  sameSnapshot('unnamed and named attribute identifiers', () => make({ subject: [{ oid: '1.2.3.4.5', value: 'a' }, { oid: '1.2.3.4.5', kind: 'printable', value: 'b' }, { oid: '1.2.840.113549.1.9.1', kind: 'ia5', value: 'x@y.z' }, { oid: '0.9.2342.19200300.100.1.25', kind: 'ia5', value: 'example' }, { oid: '2.5.4.5', kind: 'printable', value: '123' }, { oid: '2.5.4.97', value: 'org id' }, { oid: '1.3.6.1.4.1.311.60.2.1.3', kind: 'printable', value: 'US' }] }).der)
  sameSnapshot('the issuer differing from the subject', () => make({ issuer: [{ oid: '2.5.4.6', kind: 'printable', value: 'US' }, { oid: CN, value: 'Issuing CA' }] }).der)
  sameSnapshot('a name with no attribute in an RDN', () => make({ subject: [{ oid: CN, value: 'x' }] }).der)
  for (const [label, element] of [['BMP string with a surrogate', M.str('bmp', 'a\u{1F600}b')], ['BMP string of odd length', M.der(0x1e, Uint8Array.of(0, 0x61, 0x62))], ['UniversalString of the wrong length', M.der(0x1c, Uint8Array.of(0, 0, 0x61))], ['UniversalString past U+10FFFF', M.der(0x1c, Uint8Array.of(0, 0x20, 0, 0))], ['UTF-8 string that is not UTF-8', M.der(0x0c, Uint8Array.of(0x61, 0xff))], ['UTF-8 string with an overlong sequence', M.der(0x0c, Uint8Array.of(0xc0, 0x80))], ['UTF-8 string with a surrogate', M.der(0x0c, Uint8Array.of(0xed, 0xa0, 0x80))], ['VisibleString', M.str('visible', 'abc')], ['GeneralString', M.str('general', 'abc')], ['an INTEGER', M.int(5n)], ['a NULL', M.nul()], ['an OID', M.oid('1.2.3')], ['a UTCTime', M.time('260101000000Z')]] as const) {
    sameSnapshot(`a value that is ${label}`, () => make({ subject: [{ oid: CN, value: 'x', raw: element }] }).der)
  }
  sameSnapshot('a UTF-8 string with a byte order mark and a NUL', () => make({ subject: [{ oid: CN, kind: 'utf8', value: Uint8Array.of(0xef, 0xbb, 0xbf, 0x61, 0, 0x62) }] }).der)
  sameSnapshot('one-byte strings with bytes past ASCII', () => make({ subject: [{ oid: CN, kind: 'ia5', value: Uint8Array.of(0x61, 0xe9, 0x62) }, { oid: '2.5.4.10', kind: 'teletex', value: Uint8Array.of(0x61, 0xe9, 0x62) }, { oid: '2.5.4.11', kind: 'printable', value: Uint8Array.of(0x61, 0, 0x62) }] }).der)
  sameSnapshot('wide strings with controls and a byte order mark', () => make({ subject: [{ oid: CN, kind: 'bmp', value: '\ufeffa\u0000b\u0080' }, { oid: '2.5.4.10', kind: 'universal', value: 'a\u0001b\u0085' }] }).der)
  it('refuses a name whose value is a BIT STRING, which Node cannot print', () => {
    const certificate = new pageX509(make({ subject: [{ oid: CN, value: 'x', raw: M.bits(Uint8Array.of(1, 2, 3)) }] }).der)
    expect(() => certificate.subject).toThrow(/BIT STRING/)
  })
})

describe('the validity and the serial number', () => {
  const times: Array<['utc' | 'generalized', string]> = [
    ['utc', '260101000000Z'], ['utc', '260101000000+0100'], ['utc', '260101000000-0100'], ['utc', '2601010000+0100'], ['utc', 'abcdefghijklm'], ['utc', '26010100000aZ'],
    ['utc', '260101000000Zx'], ['utc', '260101000000.5Z'], ['utc', '260101000060Z'], ['utc', '260229000000Z'], ['utc', '240229000000Z'], ['utc', '491231235959Z'], ['utc', '500101000000Z'],
    ['utc', '2601010000Z'], ['utc', '260101000000'], ['utc', ''], ['utc', 'Z'],
    ['generalized', '20260101000000Z'], ['generalized', '20260101000000+0100'], ['generalized', '20260101000000-0130'], ['generalized', '20260101000000.5Z'], ['generalized', '20260101000000.123456789Z'],
    ['generalized', '20260101000000.Z'], ['generalized', '20260101000000,5Z'], ['generalized', '2026ab01000000Z'], ['generalized', '12345678901234Z'], ['generalized', '19491231235959Z'],
    ['generalized', '99991231235959Z'], ['generalized', '00000101000000Z'], ['generalized', '20260101240000Z'], ['generalized', '20261301000000Z'], ['generalized', '20260101000060Z'],
    ['generalized', '20260230000000Z'], ['generalized', '20240229000000Z'], ['generalized', '20260305040506Z'], ['generalized', '2026010100Z'], ['generalized', '20260101000000'], ['generalized', ''],
    ['generalized', '20260101000000+1300'], ['generalized', '20260101000000+0160']
  ]
  for (const [kind, text] of times) {
    it(`${kind} time ${JSON.stringify(text)}`, () => {
      const given = make({ notBefore: M.time(text, kind), notAfter: M.time(text, kind) }).der
      const pageSnapshot = outcome(() => snapshot(new pageX509(given)))
      const nodeSnapshot = outcome(() => snapshot(new nodeX509(given)))
      // Node builds the Date of a time it cannot read from uninitialised memory, so what it holds is not a value to match.
      const read = nodeSnapshot.returned as Record<string, { returned?: unknown }> | undefined
      for (const [text, date] of [['validFrom', 'validFromDate'], ['validTo', 'validToDate']] as const) {
        if (read?.[text]?.returned === 'Bad time value') for (const side of [pageSnapshot, nodeSnapshot]) delete (side.returned as Record<string, unknown>)[date]
      }
      expect(pageSnapshot).toEqual(nodeSnapshot)
    })
  }
  const serials: Array<[string, bigint | Uint8Array]> = [
    ['zero', 0n], ['one', 1n], ['minus one', -1n], ['minus 256', -256n], ['2^159 + 5', (1n << 159n) + 5n], ['2^160 + 5', (1n << 160n) + 5n], ['0x80', Uint8Array.of(0x80)], ['0xff00', Uint8Array.of(0xff, 0)],
    ['a padded zero', Uint8Array.of(0, 0, 1)], ['empty', Uint8Array.of()], ['0x00 0x80', Uint8Array.of(0, 0x80)], ['0xff 0x7f', Uint8Array.of(0xff, 0x7f)], ['0x0f', 15n], ['0x0abc', 0xabcn]
  ]
  for (const [label, serial] of serials) sameSnapshot(`serial ${label}`, () => make({ serial }).der)
  for (const version of [1, 2, 3] as const) sameSnapshot(`version ${version}`, () => make({ version }).der)
})

describe('extensions', () => {
  const E = M.rawExtension
  const extensionCases: Array<[string, M.Extension[]]> = [
    ['every kind of alternative name', [M.subjectAltName([{ dns: 'a.example.com' }, { dns: 'we"ird, name' }, { email: 'x@y.z' }, { uri: 'http://u/p' }, { ip: Uint8Array.of(1, 2, 3, 4) }, { ip: Uint8Array.from({ length: 16 }, (_, at) => at * 3) }, { dir: [{ oid: CN, value: 'dirname, x' }] }, { rid: '1.2.3.4' }, { rid: '2.5.4.3' }, { other: { oid: '1.3.6.1.4.1.311.20.2.3', value: M.str('utf8', 'upn@x') } }, { other: { oid: '1.2.3', value: M.str('utf8', 'upn@x') } }, { edi: M.ctx(1, M.str('utf8', 'p')) }, { x400: M.seq() }])]],
    ['alternative names that are not an extension', [E('2.5.29.17', Uint8Array.of(1, 2, 3))]],
    ['an empty alternative name sequence', [E('2.5.29.17', M.seq())]],
    ['two alternative name extensions', [M.subjectAltName([{ dns: 'a' }]), M.subjectAltName([{ dns: 'b' }])]],
    ['a critical alternative name extension', [M.subjectAltName([{ dns: 'a' }], true)]],
    ['addresses of the wrong length', [M.subjectAltName([{ ip: Uint8Array.of(1, 2, 3) }, { ip: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }])]],
    ['an address with a mask', [M.subjectAltName([{ ip: Uint8Array.of(1, 2, 3, 4, 255, 255, 255, 0) }])]],
    ['text that needs quoting', [M.subjectAltName([{ dns: Buffer.from('bücher.example') }, { dns: Buffer.from('o\'brien') }, { dns: 'a\u007fb' }, { dns: 'tab\there' }, { email: 'a"b@c' }, { uri: 'http://x/a b' }, { dns: Buffer.from('\u{1F600}') }, { dns: Uint8Array.of(0xff, 0xfe) }, { dns: Uint8Array.of(0x61, 0, 0x62) }, { dns: '' }])]],
    ['directory names', [M.subjectAltName([{ dir: [{ oid: CN, value: 'a, b' }, { oid: '2.5.4.10', value: 'é' }] }, { dir: [] }, { dir: [[{ oid: CN, value: 'x' }, { oid: '2.5.4.11', value: 'y' }]] }, { dir: [{ oid: '1.2.3', value: 'v' }] }, { dir: [{ oid: CN, kind: 'bmp', value: 'bmp' }] }, { dir: [{ oid: CN, value: 'a\u0001b\n' }, { oid: '2.5.4.10', value: '#x ' }] }])]],
    ['other names', [M.subjectAltName([
      { other: { oid: '1.3.6.1.5.5.7.8.9', value: M.str('utf8', 'smtp@x') } }, { other: { oid: '1.3.6.1.5.5.7.8.7', value: M.str('ia5', '_sip.x') } }, { other: { oid: '1.3.6.1.5.5.7.8.5', value: M.str('utf8', 'xmpp@x') } },
      { other: { oid: '1.3.6.1.4.1.311.20.2.3', value: M.str('utf8', 'upn@x') } }, { other: { oid: '1.3.6.1.5.5.7.8.8', value: M.str('utf8', 'nai') } }, { other: { oid: '1.3.6.1.5.5.7.8.9', value: M.str('ia5', 'smtp@x') } },
      { other: { oid: '1.3.6.1.5.5.7.8.9', value: M.int(5n) } }, { other: { oid: '1.3.6.1.4.1.311.20.2.3', value: M.str('utf8', 'up"n, @x') } }, { other: { oid: '1.3.6.1.5.5.2', value: M.str('utf8', 'krb') } },
      { other: { oid: '1.3.6.1.4.1.311.20.2.3', value: M.str('bmp', 'bmp') } }, { other: { oid: '1.3.6.1.4.1.311.20.2.3', value: M.str('printable', 'pr') } }, { other: { oid: '1.3.6.1.5.5.7.8.7', value: M.str('ia5', 'a\u007fb,c') } },
      { other: { oid: '1.3.6.1.5.5.7.8.7', value: M.der(0x16, Uint8Array.of(0x61, 0xe9)) } }, { other: { oid: '1.3.6.1.4.1.311.20.2.3', value: M.str('utf8', Uint8Array.of(0x61, 0xff, 0x62)) } }
    ])]],
    ['registered identifiers', [M.subjectAltName([{ rid: '2.5.4.3' }, { rid: '1.3.6.1.4.1.311.20.2.3' }, { rid: '2.16.840.1.101.3.4.2.1' }, { rid: '1.2.840.113549.1.1.11' }])]],
    ['characters that need no quoting and some that do', [M.subjectAltName([{ email: 'a@b.c' }, { uri: 'x\'y' }, { dns: 'a\\b' }, { dns: 'a,b' }, { dns: 'sp ace' }, { dns: '~tilde' }, { dns: '{brace}' }])]],
    ['names of types no certificate has', [E('2.5.29.17', M.seq(M.der(0x8a, Uint8Array.of(1)), M.der(0x89, Uint8Array.of(65))))]],
    ['fifty alternative names', [M.subjectAltName(Array.from({ length: 50 }, (_, at) => ({ dns: `host${at}.example.com` })))]],
    ['access descriptions', [M.authorityInfoAccess([{ method: '1.3.6.1.5.5.7.48.1', location: { uri: 'http://ocsp.x/' } }, { method: '1.3.6.1.5.5.7.48.2', location: { uri: 'http://ca/x.crt' } }, { method: '1.2.3', location: { dns: 'foo' } }, { method: '1.3.6.1.5.5.7.48.1', location: { dns: 'a\nb' } }])]],
    ['access methods', [M.authorityInfoAccess(['1.3.6.1.5.5.7.48.1', '1.3.6.1.5.5.7.48.2', '1.3.6.1.5.5.7.48.3', '1.3.6.1.5.5.7.48.4', '1.3.6.1.5.5.7.48.5', '1.3.6.1.5.5.7.48.7', '1.3.6.1.5.5.7.48.10', '2.5.4.3', '1.3.6.1.5.5.7.48.12', '1.3.6.1.5.5.7.48.99'].map((method) => ({ method, location: { uri: 'http://x' } })))]],
    ['access locations', [M.authorityInfoAccess([{ method: '1.3.6.1.5.5.7.48.1', location: { email: 'a@b' } }, { method: '1.3.6.1.5.5.7.48.1', location: { ip: Uint8Array.of(1, 2, 3, 4) } }, { method: '1.3.6.1.5.5.7.48.1', location: { dir: [{ oid: CN, value: 'x' }] } }, { method: '1.3.6.1.5.5.7.48.1', location: { rid: '1.2.3' } }, { method: '1.3.6.1.5.5.7.48.1', location: { other: { oid: '1.2.3', value: M.int(1n) } } }, { method: '1.3.6.1.5.5.7.48.1', location: { uri: 'a"b' } }, { method: '1.3.6.1.5.5.7.48.1', location: { uri: 'a b:c' } }, { method: '1.3.6.1.5.5.7.48.1', location: { uri: 'http://a:b/c' } }, { method: '1.3.6.1.5.5.7.48.1', location: { uri: 'x\ny' } }])]],
    ['no access descriptions', [E('1.3.6.1.5.5.7.1.1', M.seq())]],
    ['access descriptions that are not an extension', [E('1.3.6.1.5.5.7.1.1', Uint8Array.of(1, 2, 3))]],
    ['extended key usages', [M.extendedKeyUsage(['1.3.6.1.5.5.7.3.1', '2.5.29.37.0', '1.3.6.1.4.1.311.10.3.4'])]],
    ['an empty extended key usage', [E('2.5.29.37', M.seq())]],
    ['an extended key usage that is not an extension', [E('2.5.29.37', Uint8Array.of(1, 2, 3))]],
    ['two extended key usages', [M.extendedKeyUsage(['1.2.3']), M.extendedKeyUsage(['1.2.4'])]],
    ['no constraint', []],
    ['a CA', [M.basicConstraints(true)]],
    ['a CA that may sign certificates', [M.basicConstraints(true), M.keyUsage([0, 5])]],
    ['a CA that may not', [M.basicConstraints(true), M.keyUsage([0])]],
    ['a CA with only certificate signing', [M.basicConstraints(true), M.keyUsage([5])]],
    ['a CA with a path length', [M.basicConstraints(true, 3)]],
    ['not a CA', [M.basicConstraints(false)]],
    ['a non-critical CA', [M.basicConstraints(true, undefined, false)]],
    ['constraints that are not an extension', [E('2.5.29.19', Uint8Array.of(1, 2, 3))]],
    ['a negative path length', [E('2.5.29.19', M.seq(M.bool(true), M.int(-1n)), true)]],
    ['a path length with no CA', [E('2.5.29.19', M.seq(M.int(2n)), true)]],
    ['two basic constraints', [M.basicConstraints(true), M.basicConstraints(false)]],
    ['a CA with a key usage that is not an extension', [M.basicConstraints(true), E('2.5.29.15', Uint8Array.of(1, 2))]],
    ['a key usage only', [M.keyUsage([5])]],
    ['a Netscape certificate type', [E('2.16.840.1.113730.1.1', M.bits(Uint8Array.of(0x04), 2))]],
    ['an unknown critical extension', [E('1.2.3.4', M.seq(), true)]],
    ['key identifiers', [M.subjectKeyIdentifier(Uint8Array.of(1, 2, 3)), M.authorityKeyIdentifier({ keyId: Uint8Array.of(1, 2, 3), serial: 5n })]]
  ]
  for (const [label, extensions] of extensionCases) sameSnapshot(label, () => make({ extensions }).der)
  sameSnapshot('a version 1 certificate that is its own issuer, with a CA key', () => make({ version: 1 }).der)
  sameSnapshot('a version 1 certificate with another issuer', () => make({ version: 1, issuer: [{ oid: CN, value: 'other' }] }).der)
  sameSnapshot('a version 2 certificate', () => make({ version: 2 }).der)
})

describe('signature algorithms and public keys', () => {
  const rsaPss = nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength: 1024 } as never) as unknown as nodeCrypto.KeyPairKeyObjectResult
  const kinds: M.SignatureKind[] = ['rsa-md5', 'rsa-sha1', 'rsa-sha224', 'rsa-sha256', 'rsa-sha384', 'rsa-sha512']
  for (const signature of kinds) sameSnapshot(`${signature} signed by an RSA key`, () => M.makeCertificate({ signer: rsa.privateKey, signature }).der)
  for (const signature of ['ecdsa-sha1', 'ecdsa-sha256', 'ecdsa-sha384', 'ecdsa-sha512'] as const) sameSnapshot(`${signature}`, () => M.makeCertificate({ signer: ec.privateKey, signature }).der)
  sameSnapshot('ed25519', () => M.makeCertificate({ signer: ed.privateKey, signature: 'ed25519' }).der)
  sameSnapshot('rsa-pss', () => M.makeCertificate({ signer: rsaPss.privateKey, signature: 'rsa-pss-sha256' }).der)
  for (const curve of ['P-384', 'P-521']) {
    const key = nodeCrypto.generateKeyPairSync('ec', { namedCurve: curve })
    sameSnapshot(`a ${curve} key`, () => M.makeCertificate({ signer: key.privateKey, signature: 'ecdsa-sha384' }).der)
  }
  sameSnapshot('a public key that differs from the signer', () => M.makeCertificate({ signer: ed.privateKey, signature: 'ed25519', publicKey: nodeCrypto.generateKeyPairSync('x25519').publicKey }).der)
  sameSnapshot('an RSA key with the exponent 3', () => M.makeCertificate({ signer: nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024, publicExponent: 3 }).privateKey, signature: 'rsa-sha1' }).der)
  sameSnapshot('an outer algorithm that differs from the inner one', () => make({ outerSignature: 'ecdsa-sha384' }).der)
})

describe('PEM blocks with a header', () => {
  const der = make({ extensions: [M.subjectAltName([{ dns: 'a.b' }])] }).der
  const b64 = Buffer.from(der).toString('base64')
  const wrapped = (width: number): string[] => b64.match(new RegExp(`.{1,${width}}`, 'g'))!
  const block = (head: string, lines: string[] = wrapped(64), eol = '\n'): string => `-----BEGIN CERTIFICATE-----\n${head}${lines.join(eol)}\n-----END CERTIFICATE-----\n`.replace(/\n/g, eol)
  const iv = '00112233445566778899AABBCCDDEEFF'
  const headers: Array<[string, string]> = [
    ['an unknown header', 'Foo: bar\n\n'], ['a header past 255 characters', `Foo: ${'x'.repeat(300)}\n\n`], ['no Proc-Type first', `DEK-Info: AES-128-CBC,${iv}\n\n`], ['Proc-Type second', `Foo: bar\nProc-Type: 4,ENCRYPTED\n\n`],
    ['a Proc-Type prefix', 'XProc-Type: 4,ENCRYPTED\n\n'], ['no DEK-Info', 'Proc-Type: 4,ENCRYPTED\n\n'], ['another header after Proc-Type', 'Proc-Type: 4,ENCRYPTED\nFoo: bar\n\n'], ['Proc-Type 5', 'Proc-Type: 5,ENCRYPTED\n\n'],
    ['a semicolon in Proc-Type', 'Proc-Type: 4;ENCRYPTED\n\n'], ['Proc-Type with no space', 'Proc-Type:4,ENCRYPTED\n\n'], ['MIC-ONLY', 'Proc-Type: 4,MIC-ONLY\n\n'], ['MIC-CLEAR', 'Proc-Type: 4,MIC-CLEAR\n\n'],
    ['lower case encrypted', 'Proc-Type: 4,encrypted\n\n'], ['ENCRYPTED run into text', `Proc-Type: 4,ENCRYPTEDxx\nDEK-Info: AES-128-CBC,${iv}\n\n`], ['an unknown cipher', `Proc-Type: 4,ENCRYPTED\nDEK-Info: FOO-CBC,${iv}\n\n`],
    ['the cipher NULL', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: NULL,\n\n'], ['no comma after the cipher', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC\n\n'], ['characters that are no hex in the IV', `Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${iv.replace('00', 'ZZ')}\n\n`],
    ['an IV that is short', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\n'], ['an IV for an 8 byte cipher that is short', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: DES-EDE3-CBC,00\n\n'], ['a second comma before the IV', `Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,,${iv}\n\n`],
    ['an IV for a cipher that takes none', `Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-ECB,${iv}\n\n`], ['an empty IV for a cipher that takes none', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-ECB,\n\n']
  ]
  for (const [label, head] of headers) sameSnapshot(label, () => block(head))
  sameSnapshot('a header of CRLF lines', () => block(headers[5]![1].replace(/\n/g, '\r\n'), wrapped(64), '\r\n'))
  sameSnapshot('a header and lines of 72 characters', () => block('Foo: bar\n\n', wrapped(72)))
  sameSnapshot('a header and a last line longer than 64', () => block('Foo: bar\n\n', [...wrapped(64).slice(0, -1), 'A'.repeat(65)]))
  sameSnapshot('a header and a line shorter than 64 before the last', () => block('Foo: bar\n\n', [wrapped(64)[0]!.slice(0, 60), ...wrapped(64).slice(1)]))
  sameSnapshot('a header and a second line shorter than 64', () => block('Foo: bar\n\n', [wrapped(64)[0]!, wrapped(64)[1]!.slice(0, 60), ...wrapped(64).slice(2)]))
  sameSnapshot('a header and no data', () => block('Foo: bar\n\n', []))
  sameSnapshot('a header with no blank line after it', () => block('Foo: bar\n'))
  sameSnapshot('a Proc-Type header with no blank line after it', () => block('Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n'))
  sameSnapshot('two blank lines after a header', () => block('Foo: bar\n\n\n'))
  sameSnapshot('a header after the first line of data', () => `-----BEGIN CERTIFICATE-----\n${wrapped(64)[0]}\nFoo: bar\n\n${wrapped(64).slice(1).join('\n')}\n-----END CERTIFICATE-----\n`)
  sameSnapshot('a blank line first, then a header', () => `-----BEGIN CERTIFICATE-----\n\nFoo: bar\n\n${wrapped(64).join('\n')}\n-----END CERTIFICATE-----\n`)
  sameSnapshot('a blank line first and then data', () => `-----BEGIN CERTIFICATE-----\n\n${wrapped(64).join('\n')}\n-----END CERTIFICATE-----\n`)
  sameSnapshot('a colon on the first line of data', () => block('', [`${wrapped(64)[0]}:`, ...wrapped(64).slice(1)]))
  sameSnapshot('a colon on the second line of data', () => block('', [wrapped(64)[0]!, `${wrapped(64)[1]}:`, ...wrapped(64).slice(2)]))
  sameSnapshot('lines of 72 characters and no header', () => block('', wrapped(72)))
  sameSnapshot('a short first line and no header', () => block('', [wrapped(64)[0]!.slice(0, 60), ...wrapped(64).slice(1)]))
  sameSnapshot('a data line of spaces after a header', () => block('Foo: bar\n\n', [wrapped(64)[0]!, '   ', ...wrapped(64).slice(1)]))
  it('refuses, by name, a header whose cipher and IV are ones it reads: the passphrase is the missing part', () => {
    expect(() => new pageX509(block(`Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${iv}\n\n`))).toThrow(/encrypted with a passphrase/)
  })
})

describe('PEM and DER input', () => {
  const made = make({ extensions: [M.subjectAltName([{ dns: 'a.b' }]), M.basicConstraints(true)] })
  const der = Buffer.from(made.der)
  const pem = made.pem
  const body = (replace: (text: string) => string): (() => unknown) => () => replace(pem)
  const inputs: Array<[string, () => unknown]> = [
    ['a PEM string', () => pem], ['a PEM Buffer', () => Buffer.from(pem)], ['a Uint8Array of DER', () => new Uint8Array(der)], ['a DataView of DER', () => new DataView(der.buffer, der.byteOffset, der.length)], ['DER and trailing bytes', () => Buffer.concat([der, Buffer.from('xx')])],
    ['an empty string', () => ''], ['an empty DataView', () => new DataView(new ArrayBuffer(0))], ['garbage', () => 'garbage'], ['truncated DER', () => der.subarray(0, 100)], ['10 bytes of DER', () => der.subarray(0, 10)], ['3 bytes of DER', () => der.subarray(0, 3)],
    ['an empty sequence', () => Buffer.from(M.seq())], ['a sequence of three empty things', () => Buffer.from(M.seq(M.seq(), M.seq(), M.bits(Uint8Array.of(1))))],
    ['an ArrayBuffer', () => der.buffer.slice(der.byteOffset, der.byteOffset + der.length)], ['a number', () => 5], ['undefined', () => undefined], ['null', () => null], ['an array', () => [1, 2]], ['an object', () => ({})],
    ['PEM with CRLF line ends', body((text) => text.replace(/\n/g, '\r\n'))], ['PEM after other text', body((text) => `hello\n${text}`)], ['PEM before other text', body((text) => `${text}junk`)], ['PEM with an X509 label', body((text) => text.replace(/CERTIFICATE/g, 'X509 CERTIFICATE'))],
    ['PEM with a TRUSTED label', body((text) => text.replace(/CERTIFICATE/g, 'TRUSTED CERTIFICATE'))], ['PEM with another label', body((text) => text.replace(/CERTIFICATE/g, 'FOO'))], ['PEM with no end line', body((text) => text.split('-----END')[0]!)],
    ['PEM with a bad character', body((text) => text.replace(/\nMI/, '\n!I'))], ['PEM with a header', body((text) => text.replace('-----\n', '-----\nFoo: bar\n\n'))], ['PEM with an encryption header', body((text) => text.replace('-----\n', '-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\n'))],
    ['PEM with a MIC header', body((text) => text.replace('-----\n', '-----\nProc-Type: 4,MIC-ONLY\n\n'))], ['PEM with an empty body', () => '-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----\n'], ['two PEM certificates', body((text) => text + text)],
    ['a junk PEM block first', body((text) => `-----BEGIN FOO-----\nAAAA\n-----END FOO-----\n${text}`)], ['PEM with no final newline', body((text) => text.trimEnd())], ['lower case PEM labels', body((text) => text.toLowerCase())],
    ['PEM with mismatched end label', body((text) => text.replace('END CERTIFICATE', 'END FOO'))], ['PEM with a blank line first', body((text) => text.replace('-----\n', '-----\n\n'))], ['PEM with a blank line inside', body((text) => text.replace(/\n(.*?)\n/, '\n$1\n\n'))],
    ['PEM with data after the end line', body((text) => `${text}garbage`)], ['PEM with a byte order mark', body((text) => `\ufeff${text}`)], ['PEM with trailing tabs', body((text) => text.replace(/\n/g, '\t\n'))], ['PEM with trailing spaces after the dashes', body((text) => text.replace('-----\n', '-----  \n'))],
    ['PEM with spaces before the begin line', body((text) => ` ${text}`)], ['PEM as one long line', () => `-----BEGIN CERTIFICATE-----\n${der.toString('base64')}\n-----END CERTIFICATE-----\n`], ['a short base64 body', () => '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n'],
    ['a bad base64 body', () => '-----BEGIN CERTIFICATE-----\n!!!!\n-----END CERTIFICATE-----\n'], ['a body of zeros', () => '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'], ['only a begin line', () => '-----BEGIN CERTIFICATE-----\n'],
    ['PEM of DER with a wrong first tag', () => M.toPem(Uint8Array.from(der, (byte, at) => at === 0 ? 0x31 : byte))], ['PEM of DER with a wrong second tag', () => M.toPem(Uint8Array.from(der, (byte, at) => at === 4 ? 0x31 : byte))],
    ['PEM of truncated DER', () => M.toPem(der.subarray(0, 100))], ['PEM of DER and trailing bytes', () => M.toPem(Buffer.concat([der, Buffer.from([1, 2, 3])]))], ['PEM of an empty sequence', () => M.toPem(M.seq())],
    ['PEM of three empty things', () => M.toPem(M.seq(M.seq(), M.seq(), M.bits(Uint8Array.of(1))))]
  ]
  for (const [label, input] of inputs) sameSnapshot(label, input)
  it('is called as a class', () => {
    expect(outcome(() => (pageX509 as unknown as (input: unknown) => unknown)(pem))).toEqual(outcome(() => (nodeX509 as unknown as (input: unknown) => unknown)(pem)))
  })
  it('has the shape of Node\'s class', () => {
    const certificate = new pageX509(pem)
    const real = new nodeX509(pem)
    expect(Object.getOwnPropertyNames(pageX509.prototype)).toEqual(Object.getOwnPropertyNames(nodeX509.prototype))
    expect(Object.getOwnPropertyNames(pageX509)).toEqual(Object.getOwnPropertyNames(nodeX509))
    expect(Object.getOwnPropertySymbols(certificate).map(String)).toEqual(Object.getOwnPropertySymbols(real).map(String))
    expect(Object.keys(certificate)).toEqual(Object.keys(real))
    expect(PROPERTIES.every((name) => certificate[name] === certificate[name] || name === 'issuerCertificate')).toBe(true)
    expect(certificate.raw === certificate.raw && certificate.publicKey === certificate.publicKey && certificate.validFromDate === certificate.validFromDate).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------------- the questions

interface Side { X509: typeof nodeX509, publicKey: (pem: string) => unknown, privateKey: (pem: string) => unknown }
const SIDES: Record<'page' | 'node', Side> = {
  page: { X509: pageX509, publicKey: (pem) => page.createPublicKey(pem), privateKey: (pem) => page.createPrivateKey(pem) },
  node: { X509: nodeX509, publicKey: (pem) => nodeCrypto.createPublicKey(pem), privateKey: (pem) => nodeCrypto.createPrivateKey(pem) }
}
const publicPem = (key: nodeCrypto.KeyObject): string => (key.type === 'public' ? key : nodeCrypto.createPublicKey(key)).export({ type: 'spki', format: 'pem' }) as string
const privatePem = (key: nodeCrypto.KeyObject): string => key.export({ type: 'pkcs8', format: 'pem' }) as string

/** `ask` on each class's reading of `der`, once for each named question, so a mismatch names the question. */
function agree (der: Uint8Array | string, questions: Record<string, (certificate: Record<string, any>, side: Side) => unknown>): void {
  const answers = (side: Side): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    const certificate = outcome(() => new side.X509(der))
    if (certificate.threw !== undefined) return { certificate }
    const read = new side.X509(der)
    for (const [label, ask] of Object.entries(questions)) out[label] = outcome(() => ask(read, side))
    return out
  }
  expect(answers(SIDES.page)).toEqual(answers(SIDES.node))
}

describe('checkHost, checkEmail and checkIP', () => {
  const HOSTS = ['example.com', 'EXAMPLE.COM', 'www.example.com', 'a.b.example.com', 'example.com.', '.example.com', 'example', '', 'exa mple.com', 'a.example.com', 'foo.example.com', 'foobar.example.com', 'bar.foo.example.com', 'foo.bar.example.com', 'xn--bcher-kva.example', 'bücher.example', 'b.example', 'a', 'a.b', 'com', 'b.com', 'example.org', '127.0.0.1', '1.2.3.4', 'foo\u0000.example.com', '-.example.com', 'foo.example.com\u0000', 'foo.xn--bcher-kva.example']
  const OPTIONS: Array<Record<string, unknown> | undefined> = [
    undefined, {}, { subject: 'always' }, { subject: 'never' }, { subject: 'default' }, { wildcards: false }, { partialWildcards: false }, { multiLabelWildcards: true }, { singleLabelSubdomains: true },
    { wildcards: true, partialWildcards: true, multiLabelWildcards: true, singleLabelSubdomains: true }, { subject: 'always', wildcards: false }, { subject: 'never', multiLabelWildcards: true }
  ]
  const NAMES: Array<[string, M.GeneralName[] | undefined, M.NameSpec]> = [
    ['an exact name', [{ dns: 'example.com' }], [{ oid: CN, value: 'other.example' }]],
    ['two names', [{ dns: 'a.example.com' }, { dns: 'b.example.com' }], [{ oid: CN, value: 'example.com' }]],
    ['a wildcard', [{ dns: '*.example.com' }], [{ oid: CN, value: 'example.org' }]],
    ['wildcards of one label that are not the first', [{ dns: 'foo.*.com' }, { dns: 'foo.example.*' }], [{ oid: CN, value: 'x' }]],
    ['partial wildcards', [{ dns: 'f*.example.com' }, { dns: '*oo.example.com' }, { dns: 'f*o.example.com' }, { dns: 'fo*o.example.com' }], [{ oid: CN, value: 'x' }]],
    ['a wildcard that is the whole name, or the top level', [{ dns: '*' }, { dns: '*.com' }, { dns: '*.' }], [{ oid: CN, value: 'x' }]],
    ['wildcards in more than one label', [{ dns: '*.*.example.com' }, { dns: '*.example.*' }, { dns: '*example.com' }], [{ oid: CN, value: 'x' }]],
    ['a wildcard in an internationalised label', [{ dns: 'xn--*.example' }, { dns: '*.xn--bcher-kva.example' }, { dns: 'x*.xn--bcher-kva.example' }], [{ oid: CN, value: 'x' }]],
    ['upper case names', [{ dns: 'EXAMPLE.com' }, { dns: 'WWW.Example.COM' }, { dns: '*.EXAMPLE.org' }], [{ oid: CN, value: 'x' }]],
    ['a trailing dot', [{ dns: 'example.com.' }, { dns: '.example.com' }], [{ oid: CN, value: 'x' }]],
    ['no alternative names', undefined, [{ oid: CN, value: 'example.com' }]],
    ['a wildcard common name', undefined, [{ oid: CN, value: '*.example.com' }]],
    ['several common names', undefined, [{ oid: CN, value: 'a.example.com' }, { oid: '2.5.4.10', value: 'org' }, { oid: CN, value: 'b.example.com' }]],
    ['a common name that holds text other than UTF-8', undefined, [{ oid: CN, kind: 'bmp', value: 'example.com' }]],
    ['a common name with an unusual type', undefined, [{ oid: CN, kind: 'teletex', value: 'example.com' }, { oid: CN, kind: 'ia5', value: 'foo.example.com' }]],
    ['no names and no common name', undefined, [{ oid: '2.5.4.10', value: 'example.com' }]],
    ['alternative names that are not names of a host', [{ email: 'a@example.com' }, { uri: 'http://example.com/' }], [{ oid: CN, value: 'example.com' }]],
    ['an address and a common name', [{ ip: Uint8Array.of(127, 0, 0, 1) }], [{ oid: CN, value: 'example.com' }]],
    ['names with a NUL', [{ dns: Uint8Array.of(...Buffer.from('foo'), 0, ...Buffer.from('.example.com')) }, { dns: 'foo' }], [{ oid: CN, value: 'x' }]],
    ['a common name with a NUL', undefined, [{ oid: CN, kind: 'utf8', value: Uint8Array.of(...Buffer.from('foo'), 0, ...Buffer.from('.example.com')) }]],
    ['internationalised names', [{ dns: 'xn--bcher-kva.example' }, { dns: Buffer.from('bücher.example') }], [{ oid: CN, value: 'x' }]],
    ['an empty name', [{ dns: '' }], [{ oid: CN, value: '' }]],
    ['a label that is all dashes', [{ dns: '-.example.com' }, { dns: '*-.example.com' }], [{ oid: CN, value: 'x' }]]
  ]
  for (const [label, names, subject] of NAMES) {
    it(`finds hosts as Node does, for ${label}`, () => {
      const der = make({ subject, extensions: names === undefined ? [] : [M.subjectAltName(names)] }).der
      const questions: Record<string, (c: Record<string, any>) => unknown> = {}
      for (const host of HOSTS) for (const options of OPTIONS) questions[`${JSON.stringify(host)} ${JSON.stringify(options)}`] = (c) => c.checkHost(host, options)
      agree(der, questions)
    })
  }
  it('treats a bad host, or bad options, as Node does', () => {
    const der = make({ extensions: [M.subjectAltName([{ dns: 'example.com' }])] }).der
    const questions: Record<string, (c: Record<string, any>) => unknown> = {}
    for (const [label, value] of [['a number', 5], ['undefined', undefined], ['null', null], ['an object', {}], ['a Buffer', Buffer.from('example.com')], ['an array', ['example.com']]] as const) questions[`host ${label}`] = (c) => c.checkHost(value)
    for (const options of ['x', 5, null, [], { subject: 'sometimes' }, { subject: 5 }, { wildcards: 'yes' }, { partialWildcards: 1 }, { multiLabelWildcards: null }, { singleLabelSubdomains: {} }, { unknown: true }]) questions[`options ${JSON.stringify(options)}`] = (c) => c.checkHost('example.com', options)
    agree(der, questions)
  })
  const EMAILS = ['a@example.com', 'A@EXAMPLE.COM', 'a@Example.com', 'b@example.com', 'a@example.org', '@example.com', 'a@', 'a', '', 'a@b@example.com', 'a@example.com ', 'a@sub.example.com', 'user@example.com', 'USER@example.com', 'some.one@example.com', 'ü@example.com']
  const MAIL_NAMES: Array<[string, M.GeneralName[] | undefined, M.NameSpec]> = [
    ['an address', [{ email: 'a@example.com' }], [{ oid: CN, value: 'x' }]],
    ['an address in capitals', [{ email: 'A@EXAMPLE.COM' }, { email: 'User@Example.com' }], [{ oid: CN, value: 'x' }]],
    ['a domain only', [{ email: 'example.com' }, { email: '@example.com' }, { email: '.example.com' }], [{ oid: CN, value: 'x' }]],
    ['addresses that are not email', [{ dns: 'a@example.com' }, { uri: 'a@example.com' }], [{ oid: CN, value: 'x' }]],
    ['an address in the subject', undefined, [{ oid: '1.2.840.113549.1.9.1', kind: 'ia5', value: 'a@example.com' }, { oid: CN, value: 'x' }]],
    ['an address in the subject and others in the names', [{ email: 'b@example.com' }], [{ oid: '1.2.840.113549.1.9.1', kind: 'ia5', value: 'a@example.com' }]],
    ['two addresses in the subject', undefined, [{ oid: '1.2.840.113549.1.9.1', kind: 'ia5', value: 'a@example.com' }, { oid: '1.2.840.113549.1.9.1', kind: 'ia5', value: 'user@example.com' }]],
    ['an address with a quoted local part', [{ email: '"a b"@example.com' }, { email: 'a@@example.com' }], [{ oid: CN, value: 'x' }]],
    ['an other-name mailbox', [{ other: { oid: '1.3.6.1.5.5.7.8.9', value: M.str('utf8', 'ü@example.com') } }], [{ oid: CN, value: 'x' }]]
  ]
  for (const [label, names, subject] of MAIL_NAMES) {
    it(`finds addresses as Node does, for ${label}`, () => {
      const der = make({ subject, extensions: names === undefined ? [] : [M.subjectAltName(names)] }).der
      const questions: Record<string, (c: Record<string, any>) => unknown> = {}
      for (const email of EMAILS) for (const options of OPTIONS.slice(0, 5)) questions[`${JSON.stringify(email)} ${JSON.stringify(options)}`] = (c) => c.checkEmail(email, options)
      for (const [name, value] of [['a number', 5], ['undefined', undefined], ['null', null]] as const) questions[`email ${name}`] = (c) => c.checkEmail(value)
      agree(der, questions)
    })
  }
  const ADDRESSES = ['127.0.0.1', '127.0.0.2', '1.2.3.4', '::1', '0:0:0:0:0:0:0:1', '2001:db8::1', '2001:DB8::1', '2001:db8:0:0:0:0:0:1', '::', '0.0.0.0', '::ffff:127.0.0.1', '127.0.0.1 ', '127.0.0', '256.0.0.1', 'localhost', '', '1.2.3.4.5', '00:01:02:03:04:05:06:07', '0:1:2:3:4:5:6:7', '::127.0.0.1', '010.0.0.1',
    '01.2.3.4', '1.02.3.4', '1.2.3.04', '00.0.0.0', ' 1.2.3.4', '+1.2.3.4', '1.2.3.-4', '0x7f.0.0.1', '1.2.3.4a', '1.2.3.4\n', '1.2.3', '1.2.3.256', '1. 2.3.4', '1.2.3.4.', '.1.2.3.4', '1..2.3', '1.2.3.0004', '10.0.0.1',
    '1::', '::1:2', '1::2::3', ':1', '1:', '12345::', 'g::', ':::', '1:2:3:4:5:6:7:8', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7::', '::2:3:4:5:6:7:8', '1:2:3:4:5:6:7::8', '::1%eth0', '[::1]', '1:2:3:4:5:6:1.2.3.4', '1:2:3:4:5:6:7:1.2.3.4',
    '::1.2.3.4', '::ffff:1.2.3.4', '::1.2.3', '::01', '::0001', '::00001', ' ::1', '::1 ', '::1.2.3.04', '::1.2.3.4.5', '1.2.3.4::', '::A', '::a', '::G', 'FFFF::', '0::0', '::0:0:0:0:0:0:1', '1:2:3:4:5:6:7:8::', '::1:2:3:4:5:6:7:8', ':1::', '1::2:', '::-1', '::+1',
    '1:2:3:4:5:6:7', '1::2:3:4:5:6:7:8', '1:2:3:4:5:6::', '1:2:3:4:5:6:7:8:', ':1:2:3:4:5:6:7:8']
  const IP_NAMES: Array<[string, M.GeneralName[]]> = [
    ['one address', [{ ip: Uint8Array.of(127, 0, 0, 1) }]],
    ['several addresses', [{ ip: Uint8Array.of(1, 2, 3, 4) }, { ip: Uint8Array.from([0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]) }, { ip: Uint8Array.from({ length: 16 }, (_, at) => at === 15 ? 1 : 0) }]],
    ['a mapped address', [{ ip: Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 127, 0, 0, 1]) }]],
    ['an address of a length no address has', [{ ip: Uint8Array.of(1, 2, 3) }, { ip: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }]],
    ['no addresses', [{ dns: '127.0.0.1' }]]
  ]
  for (const [label, names] of IP_NAMES) {
    it(`finds addresses as Node does, for ${label}`, () => {
      const der = make({ extensions: [M.subjectAltName(names)] }).der
      const questions: Record<string, (c: Record<string, any>) => unknown> = {}
      for (const address of ADDRESSES) questions[JSON.stringify(address)] = (c) => c.checkIP(address)
      for (const [name, value] of [['a number', 5], ['undefined', undefined], ['null', null], ['a Buffer', Buffer.from('127.0.0.1')]] as const) questions[`address ${name}`] = (c) => c.checkIP(value)
      agree(der, questions)
    })
  }
})

describe('checkIssued', () => {
  const caKey = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const rsaKey = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
  const name = (value: string, kind: M.StringKind = 'utf8'): M.NameSpec => [{ oid: '2.5.4.10', kind, value: 'Org' }, { oid: CN, kind, value }]
  const ca = (extensions: M.Extension[], subject = name('CA')): M.MadeCertificate => make({ subject, signer: caKey.privateKey, extensions })
  const leaf = (extensions: M.Extension[], issuer = name('CA'), subject = name('leaf')): M.MadeCertificate => make({ subject, issuer, extensions })
  const skid = (...bytes: number[]): M.Extension => M.subjectKeyIdentifier(Uint8Array.of(...bytes))
  const akid = (parts: Parameters<typeof M.authorityKeyIdentifier>[0]): M.Extension => M.authorityKeyIdentifier(parts)
  const pairs: Array<[string, M.MadeCertificate, M.MadeCertificate]> = [
    ['a leaf and its CA', leaf([]), ca([M.basicConstraints(true), M.keyUsage([0, 5])])],
    ['a CA that is not a CA', leaf([]), ca([M.basicConstraints(false)])],
    ['an issuer with no extensions', leaf([]), ca([])],
    ['an issuer that cannot sign certificates', leaf([]), ca([M.basicConstraints(true), M.keyUsage([0])])],
    ['an issuer that only signs certificates', leaf([]), ca([M.keyUsage([5])])],
    ['an issuer name that differs', leaf([], name('Other CA')), ca([M.basicConstraints(true)])],
    ['an issuer name in other letters', leaf([], name('ca')), ca([M.basicConstraints(true)])],
    ['an issuer name with other spaces', leaf([], name('  C  A ')), ca([M.basicConstraints(true)])],
    ['an issuer name of another string type', leaf([], name('CA', 'printable')), ca([M.basicConstraints(true)])],
    ['an issuer name of a string type that is not folded', leaf([], name('CA', 'teletex')), ca([M.basicConstraints(true)], name('CA', 'utf8'))],
    ['an issuer name of the same non-ASCII text in other cases', leaf([], name('CÄ')), ca([M.basicConstraints(true)], name('cä'))],
    ['a key identifier that matches', leaf([akid({ keyId: Uint8Array.of(1, 2, 3) })]), ca([M.basicConstraints(true), skid(1, 2, 3)])],
    ['a key identifier that differs', leaf([akid({ keyId: Uint8Array.of(1, 2, 3) })]), ca([M.basicConstraints(true), skid(9, 9, 9)])],
    ['a key identifier and no subject key identifier', leaf([akid({ keyId: Uint8Array.of(1, 2, 3) })]), ca([M.basicConstraints(true)])],
    ['a subject key identifier and no key identifier', leaf([]), ca([M.basicConstraints(true), skid(1, 2, 3)])],
    ['a serial that matches', leaf([akid({ serial: 7n })]), make({ subject: name('CA'), signer: caKey.privateKey, serial: 7n, extensions: [M.basicConstraints(true)] })],
    ['a serial that differs', leaf([akid({ serial: 7n })]), make({ subject: name('CA'), signer: caKey.privateKey, serial: 8n, extensions: [M.basicConstraints(true)] })],
    ['an issuer and serial that match', leaf([akid({ issuer: [{ dir: name('CA') }], serial: 1n })]), ca([M.basicConstraints(true)])],
    ['an issuer name in the identifier that differs', leaf([akid({ issuer: [{ dir: name('Else') }], serial: 1n })]), ca([M.basicConstraints(true)])],
    ['an identifier of an issuer name alone', leaf([akid({ issuer: [{ dir: name('Else') }] })]), ca([M.basicConstraints(true)])],
    ['an identifier of an issuer that is not a directory name', leaf([akid({ issuer: [{ dns: 'x' }], serial: 1n })]), ca([M.basicConstraints(true)])],
    ['an identifier with all three', leaf([akid({ keyId: Uint8Array.of(1), issuer: [{ dir: name('CA') }], serial: 1n })]), ca([M.basicConstraints(true), skid(1)])],
    ['an authority key identifier that is not one', leaf([M.rawExtension('2.5.29.35', Uint8Array.of(1, 2, 3), false)]), ca([M.basicConstraints(true)])],
    ['an issuer with a doubled extension', leaf([]), ca([M.basicConstraints(true), M.basicConstraints(true)])],
    ['an issuer with a key usage that is not one', leaf([]), ca([M.basicConstraints(true), M.rawExtension('2.5.29.15', Uint8Array.of(1, 2), true)])],
    ['an issuer with a path length and no CA', leaf([]), ca([M.rawExtension('2.5.29.19', M.seq(M.int(2n)), true)])],
    ...([['basic constraints with a negative path length', M.rawExtension('2.5.29.19', M.seq(M.bool(true), M.int(-1n)), true)], ['a path length and a key usage with no certificate signing', M.keyUsage([0])],
      ['name constraints that are garbage', M.rawExtension('2.5.29.30', Uint8Array.of(1, 2), true)], ['name constraints that decode', M.rawExtension('2.5.29.30', M.seq(M.ctx(0, M.seq(M.generalName({ dns: 'x.example' })))), true)],
      ['a CRL distribution point that is garbage', M.rawExtension('2.5.29.31', Uint8Array.of(1, 2), false)], ['a CRL distribution point that decodes', M.rawExtension('2.5.29.31', M.seq(M.seq(M.ctx(0, M.ctx(0, M.generalName({ uri: 'http://x/' }))))), false)],
      ['proxy certificate information that is garbage', M.rawExtension('1.3.6.1.5.5.7.1.14', Uint8Array.of(1, 2), true)], ['a Netscape certificate type that is garbage', M.rawExtension('2.16.840.1.113730.1.1', Uint8Array.of(1, 2), false)],
      ['authority information access that is garbage', M.rawExtension('1.3.6.1.5.5.7.1.1', Uint8Array.of(1, 2), false)], ['certificate policies that are garbage', M.rawExtension('2.5.29.32', Uint8Array.of(1, 2), false)],
      ['an inhibit-any-policy extension that is garbage', M.rawExtension('2.5.29.54', Uint8Array.of(1, 2), false)], ['an unknown extension that is doubled', M.rawExtension('1.2.3.4', M.seq(), false)]] as const).flatMap(([label, extension]): Array<[string, M.MadeCertificate, M.MadeCertificate]> => [
      [`an issuer with ${label}`, leaf([]), ca(label.startsWith('a path length') ? [M.basicConstraints(true, 2), extension] : label.startsWith('an unknown') ? [extension, extension] : [extension])],
      [`a leaf with ${label}`, leaf(label.startsWith('a path length') ? [M.basicConstraints(true, 2), extension] : label.startsWith('an unknown') ? [extension, extension] : [extension]), ca([M.basicConstraints(true)])]
    ]),
    ['an issuer that signs itself', ca([M.basicConstraints(true)]), ca([M.basicConstraints(true)])],
    ['a version 1 issuer', leaf([]), make({ subject: name('CA'), signer: caKey.privateKey, version: 1 })],
    ['a leaf of a version 1 certificate', make({ subject: name('leaf'), issuer: name('CA'), version: 1 }), ca([M.basicConstraints(true)])],
    ['an issuer that has an RSA key where the leaf was signed with an EC key', leaf([]), make({ subject: name('CA'), signer: rsaKey.privateKey, signature: 'rsa-sha256', extensions: [M.basicConstraints(true)] })],
    ['an issuer that has an EC key where the leaf was signed with RSA', make({ subject: name('leaf'), issuer: name('CA'), signer: rsaKey.privateKey, signature: 'rsa-sha256' }), ca([M.basicConstraints(true)])],
    ['an empty subject and issuer', make({ subject: [], issuer: [] }), make({ subject: [], issuer: [], signer: caKey.privateKey })],
    ['names that differ only by a multi-valued RDN', leaf([], [[{ oid: CN, value: 'CA' }, { oid: '2.5.4.10', value: 'Org' }]]), ca([], [[{ oid: CN, value: 'CA' }, { oid: '2.5.4.10', value: 'Org' }]])]
  ]
  for (const [label, subject, issuer] of pairs) {
    it(`decides ${label} as Node does`, () => {
      const results = (side: Side): unknown => outcome(() => new side.X509(subject.der).checkIssued(new side.X509(issuer.der) as never))
      expect(results(SIDES.page)).toEqual(results(SIDES.node))
    })
  }
  it('refuses what is no certificate', () => {
    const certificate = leaf([])
    for (const value of [undefined, null, 5, 'pem', {}, Buffer.from(certificate.der)]) {
      const results = (side: Side): unknown => outcome(() => new side.X509(certificate.der).checkIssued(value as never))
      expect(results(SIDES.page)).toEqual(results(SIDES.node))
    }
  })
})

/** An outcome with what a failure prints of a `KeyObject` argument left out: Node shows its private symbols, the page's key shows its own state. */
const calmed = (run: () => unknown): ReturnType<typeof outcome> => {
  const result = outcome(run)
  if (result.threw !== undefined && typeof result.threw.message === 'string') result.threw.message = result.threw.message.replace(/ Received (?:Public|Private|Secret)KeyObject.*$/s, ' Received a KeyObject').replace(/ Received \{\}$/, ' Received a KeyObject')
  return result
}

describe('verify and checkPrivateKey', () => {
  const keys = {
    rsa, rsa2: nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 }), ec, ec2: nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), p384: nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-384' }),
    p521: nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-521' }), k1: nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'secp256k1' }), ed, ed2: nodeCrypto.generateKeyPairSync('ed25519'), x: nodeCrypto.generateKeyPairSync('x25519'),
    pss: nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength: 1024 } as never) as unknown as nodeCrypto.KeyPairKeyObjectResult
  }
  const names = Object.keys(keys) as Array<keyof typeof keys>
  const signed: Array<[string, M.MadeCertificate]> = [
    ...(['rsa-md5', 'rsa-sha1', 'rsa-sha224', 'rsa-sha256', 'rsa-sha384', 'rsa-sha512'] as const).map((kind): [string, M.MadeCertificate] => [kind, M.makeCertificate({ signer: keys.rsa.privateKey, signature: kind })]),
    ...(['ecdsa-sha1', 'ecdsa-sha256', 'ecdsa-sha384', 'ecdsa-sha512'] as const).map((kind): [string, M.MadeCertificate] => [kind, M.makeCertificate({ signer: keys.ec.privateKey, signature: kind })]),
    ['ecdsa-sha384 with a P-384 key', M.makeCertificate({ signer: keys.p384.privateKey, signature: 'ecdsa-sha384' })],
    ['ecdsa-sha512 with a P-521 key', M.makeCertificate({ signer: keys.p521.privateKey, signature: 'ecdsa-sha512' })],
    ['ecdsa-sha256 with a secp256k1 key', M.makeCertificate({ signer: keys.k1.privateKey, signature: 'ecdsa-sha256' })],
    ['ed25519', M.makeCertificate({ signer: keys.ed.privateKey, signature: 'ed25519' })],
    ['rsa-pss with an RSA key', M.makeCertificate({ signer: keys.rsa.privateKey, signature: 'rsa-pss-sha256' })],
    ['rsa-pss with an RSA-PSS key', M.makeCertificate({ signer: keys.pss.privateKey, signature: 'rsa-pss-sha256' })],
    ['a version 1 certificate', M.makeCertificate({ signer: keys.rsa.privateKey, signature: 'rsa-sha256', version: 1 })],
    ['a certificate with extensions', M.makeCertificate({ signer: keys.ec.privateKey, signature: 'ecdsa-sha256', extensions: [M.basicConstraints(true), M.subjectAltName([{ dns: 'x' }])] })],
    ['an outer algorithm that is another', M.makeCertificate({ signer: keys.ec.privateKey, signature: 'ecdsa-sha256', outerSignature: 'ecdsa-sha384' })],
    ['an outer algorithm of another family', M.makeCertificate({ signer: keys.ec.privateKey, signature: 'ecdsa-sha256', outerSignature: 'rsa-sha256' })],
    ['a signature that is garbage', M.makeCertificate({ signer: keys.ec.privateKey, signature: 'ecdsa-sha256', signatureBytes: Uint8Array.from({ length: 70 }, (_, at) => at) })],
    ['a signature that is empty', M.makeCertificate({ signer: keys.ec.privateKey, signature: 'ecdsa-sha256', signatureBytes: new Uint8Array(0) })],
    ['an RSA signature that is short', M.makeCertificate({ signer: keys.rsa.privateKey, signature: 'rsa-sha256', signatureBytes: Uint8Array.of(1, 2, 3) })],
    ['an Ed25519 signature that is short', M.makeCertificate({ signer: keys.ed.privateKey, signature: 'ed25519', signatureBytes: new Uint8Array(63) })]
  ]
  for (const [label, certificate] of signed) {
    it(`verifies ${label} against every key as Node does`, () => {
      const results = (side: Side): Record<string, unknown> => {
        const out: Record<string, unknown> = {}
        const read = new side.X509(certificate.der)
        for (const name of names) {
          out[`public ${name}`] = calmed(() => read.verify(side.publicKey(publicPem(keys[name].publicKey)) as never))
          out[`private ${name}`] = calmed(() => read.verify(side.privateKey(privatePem(keys[name].privateKey)) as never))
          out[`checkPrivateKey ${name}`] = calmed(() => read.checkPrivateKey(side.privateKey(privatePem(keys[name].privateKey)) as never))
          out[`checkPrivateKey public ${name}`] = calmed(() => read.checkPrivateKey(side.publicKey(publicPem(keys[name].publicKey)) as never))
        }
        return out
      }
      expect(results(SIDES.page)).toEqual(results(SIDES.node))
    })
  }
  it('answers as Node does for an argument that is no key', () => {
    const certificate = M.makeCertificate({ signer: keys.ec.privateKey, signature: 'ecdsa-sha256' })
    for (const method of ['verify', 'checkPrivateKey'] as const) {
      for (const value of [undefined, null, 5, 'key', {}, Buffer.from('x'), publicPem(keys.ec.publicKey)]) {
        const results = (side: Side): unknown => calmed(() => (new side.X509(certificate.der)[method] as (key: unknown) => unknown)(value))
        expect(results(SIDES.page)).toEqual(results(SIDES.node))
      }
    }
  })
  it('refuses a signature algorithm this build does not compute, by name, as no verdict', () => {
    // sha256WithRSAEncryption becomes an RSA signature over SHA-512/224, which has the same length of identifier.
    const known = Buffer.from(M.makeCertificate({ signer: keys.rsa.privateKey, signature: 'rsa-sha256' }).der)
    const unbuilt = Buffer.from(known.toString('hex').split(Buffer.from(M.oid('1.2.840.113549.1.1.11')).toString('hex')).join(Buffer.from(M.oid('1.2.840.113549.1.1.15')).toString('hex')), 'hex')
    const read = new pageX509(unbuilt)
    expect(() => (read.verify as (key: unknown) => unknown)(page.createPublicKey(publicPem(keys.rsa.publicKey)))).toThrow(/does not compute/)
  })
})

describe('the class as a program sees it', () => {
  const certificate = make({ extensions: [M.subjectAltName([{ dns: 'a.example' }]), M.basicConstraints(true), M.keyUsage([0, 5]), M.extendedKeyUsage(['1.3.6.1.5.5.7.3.1'])] })
  it('prints through util.inspect with the properties and the order Node prints them in', () => {
    // The text of each value is the `util` in use's (the page's own differs from Node's for a Date): the keys are the class's.
    const keys = (X509: typeof nodeX509, options?: object): string[] => [...inspect(new X509(certificate.der), options).matchAll(/(?:^|\n|\{ )\s*(\w+): /g)].map((found) => found[1]!)
    for (const options of [undefined, { depth: 0 }, { compact: false }, { breakLength: 40 }]) expect(keys(pageX509, options)).toEqual(keys(nodeX509, options))
    expect(inspect(new pageX509(certificate.der), { depth: -1 })).toBe(inspect(new nodeX509(certificate.der), { depth: -1 }))
  })
  it('prints the legacy object, the JSON and the string as Node does', () => {
    for (const read of [new pageX509(certificate.der), new nodeX509(certificate.der)]) expect(typeof read.toJSON).toBe('function')
    const json = (X509: typeof nodeX509): unknown => JSON.parse(JSON.stringify(new X509(certificate.der)))
    expect(json(pageX509)).toEqual(json(nodeX509))
  })
  it('keeps its answers across calls, as Node does', () => {
    const read = new pageX509(certificate.der)
    expect(read.subject).toBe(read.subject)
    expect(read.raw).toBe(read.raw)
    expect(read.publicKey).toBe(read.publicKey)
    expect(read.validFromDate).toBe(read.validFromDate)
    expect(read.toLegacyObject()).toEqual(read.toLegacyObject())
  })
  it('gives each certificate its own answers', () => {
    const other = make({ subject: [{ oid: CN, value: 'other' }] })
    expect(new pageX509(other.der).subject).toBe(new nodeX509(other.der).subject)
    expect(new pageX509(certificate.der).subject).not.toBe(new pageX509(other.der).subject)
  })
  it('reads the same certificate from PEM, from a Buffer and from DER alike', () => {
    expect(snapshot(new pageX509(certificate.pem))).toEqual(snapshot(new pageX509(Buffer.from(certificate.der))))
  })
  it('keeps the bytes it was given from changing under it, as Node does', () => {
    const run = (X509: typeof nodeX509): unknown => {
      const bytes = Buffer.from(certificate.der)
      const read = new X509(bytes)
      bytes.fill(0)
      const first = outcome(() => snapshot(read))
      ;(read.raw as Buffer)[0] = 0
      return [first, outcome(() => snapshot(read))]
    }
    expect(run(pageX509)).toEqual(run(nodeX509))
  })
  it('is exported where Node exports it', () => {
    expect(page.X509Certificate).toBe(pageX509)
    expect((page.default as unknown as Record<string, unknown>).X509Certificate).toBe(pageX509)
    expect(typeof nodeCrypto.X509Certificate).toBe('function')
  })
})

describe('the object of a name', () => {
  it('lists an attribute repeated very many times, in order, without copying the list for each', () => {
    const name = Array.from({ length: 100_000 }, (_, at) => [{ oid: CN, tag: 0x0c, content: new TextEncoder().encode(String(at)) }])
    const listed = nameObject(name).CN as string[]
    expect([listed.length, listed[0], listed[99_999]]).toEqual([100_000, '0', '99999'])
  }, 5_000)
})
