// What `X509Certificate` refuses while it reads a certificate, held to Node's own: encodings that OpenSSL's `d2i` rejects
// (object identifiers that are not minimal, an EXPLICIT wrapper that holds more than one element, an extension with a
// third element, a BIT STRING with more than seven unused bits, a BOOLEAN of the wrong length, an end-of-contents marker
// as an algorithm's parameter) must fail here, with Node's error, and an arc past 2^53 must print exactly. The cases are
// hand-made; a seeded fuzz of mutated certificates then checks that none is read here and refused by Node.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as M from './support/x509-maker.js'
import { ALGORITHM, EC_SPKI, extensionOf, extensionsField, nameOf, rawCertificate, type RawParts } from './support/x509-raw.js'
import { nodeX509, outcome, pageX509, snapshot } from './support/x509-compare.js'

const SHA256_RSA = M.oid('1.2.840.113549.1.1.11')
const algorithmWith = (...parameters: Uint8Array[]): Uint8Array => M.seq(SHA256_RSA, ...parameters)
const subjectWithOid = (...bytes: number[]): Uint8Array => M.seq(M.set(M.seq(M.der(0x06, Uint8Array.from(bytes)), M.str('utf8', 'victim.com'))))
const BASIC_CONSTRAINTS = M.seq(M.bool(true))

/** Both forms a program may hand over: the DER, and the PEM that reports the error of the decoding itself. */
const forms = (der: Uint8Array): Array<[string, Uint8Array | string]> => [['DER', der], ['PEM', M.toPem(der)]]

function sameConstruction (label: string, parts: RawParts, accepted?: boolean, readMembers = true): void {
  describe(label, () => {
    it.each(forms(rawCertificate(parts)))('is read as Node reads it, from %s', (_form, input) => {
      // Only constructed where the BIT STRING of a signature or a key has unused bits: Node hashes and writes back the certificate re-encoded, with the bits cleared, and crashes its process when it reads such a key.
      const read = (make: typeof pageX509): unknown => readMembers ? snapshot(new make(input)) : (() => { new make(input); return 'constructed' })()
      const pageOutcome = outcome(() => read(pageX509))
      const nodeOutcome = outcome(() => read(nodeX509))
      expect(pageOutcome).toEqual(nodeOutcome)
      if (accepted !== undefined) expect(nodeOutcome.threw === undefined).toBe(accepted)
    })
  })
}

describe('object identifiers', () => {
  sameConstruction('a sub-identifier that starts with 0x80', { subject: subjectWithOid(0x55, 0x04, 0x80, 0x03) }, false)
  sameConstruction('a last byte with its top bit set', { subject: subjectWithOid(0x55, 0x04, 0x83) }, false)
  sameConstruction('an empty one', { subject: subjectWithOid() }, false)
  sameConstruction('an arc past 2^53 that is not minimal', { subject: subjectWithOid(0x2a, 0x90, 0x80, 0x80, 0x80, 0x80, 0x80, 0x81) }, false)
  sameConstruction('an arc of 2^64, printed exactly', { subject: subjectWithOid(0x2a, 0x82, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00) }, true)
  sameConstruction('a first sub-identifier past 2^53, printed exactly', { subject: subjectWithOid(0x88, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01) }, true)
  sameConstruction('a first sub-identifier of 80 and of 128', { subject: M.seq(M.set(M.seq(M.der(0x06, Uint8Array.of(0x50, 0x01)), M.str('utf8', 'a'))), M.set(M.seq(M.der(0x06, Uint8Array.of(0x81, 0x00, 0x01)), M.str('utf8', 'b')))) }, true)
  sameConstruction('an extension identifier that is not minimal', { tail: extensionsField(M.seq(M.der(0x06, Uint8Array.of(0x55, 0x1d, 0x80, 0x13)), M.octets(M.seq()))) }, false)
  sameConstruction('a signature algorithm that is not minimal', { algorithm: M.seq(M.der(0x06, Uint8Array.of(0x2a, 0x80, 0x01))) }, false)
  sameConstruction('an empty signature algorithm identifier in the outer structure', { outerAlgorithm: M.seq(M.der(0x06, Uint8Array.of())) }, false)

  it('lets a name that carries such an identifier decide nothing about a host', () => {
    const der = rawCertificate({ subject: subjectWithOid(0x55, 0x04, 0x80, 0x03) })
    expect(() => new nodeCrypto.X509Certificate(der)).toThrow()
    expect(() => new pageX509(der)).toThrow()
  })
})

describe('the explicit wrappers', () => {
  sameConstruction('junk after the extensions inside [3]', { tail: [M.ctx(3, M.seq(extensionOf('2.5.29.19', BASIC_CONSTRAINTS)), M.int(5n))] }, false)
  sameConstruction('two elements inside the version [0]', { version: M.ctx(0, M.int(2n), M.int(2n)) }, false)
  sameConstruction('an empty [3]', { tail: [M.ctx(3)] }, false)
  sameConstruction('exactly one element inside both', { tail: extensionsField(extensionOf('2.5.29.19', BASIC_CONSTRAINTS)) }, true)
})

describe('extensions', () => {
  sameConstruction('a non-critical one with a third element, a NULL', { tail: extensionsField(M.seq(M.oid('2.5.29.19'), M.octets(BASIC_CONSTRAINTS), M.nul())) }, false)
  sameConstruction('a non-critical one with a third element, an OCTET STRING', { tail: extensionsField(M.seq(M.oid('2.5.29.19'), M.octets(BASIC_CONSTRAINTS), M.octets(BASIC_CONSTRAINTS))) }, false)
  sameConstruction('a critical one with a fourth element', { tail: extensionsField(M.seq(M.oid('2.5.29.19'), M.bool(true), M.octets(BASIC_CONSTRAINTS), M.octets(BASIC_CONSTRAINTS))) }, false)
  sameConstruction('one with an identifier and nothing else', { tail: extensionsField(M.seq(M.oid('2.5.29.19'))) }, false)
  sameConstruction('a BOOLEAN written as false', { tail: extensionsField(M.seq(M.oid('2.5.29.19'), M.bool(false), M.octets(BASIC_CONSTRAINTS))) }, true)
  sameConstruction('a BOOLEAN of one byte, 0x01', { tail: extensionsField(M.seq(M.oid('2.5.29.19'), M.der(0x01, Uint8Array.of(1)), M.octets(BASIC_CONSTRAINTS))) }, true)
  sameConstruction('a BOOLEAN of two bytes', { tail: extensionsField(M.seq(M.oid('2.5.29.19'), M.der(0x01, Uint8Array.of(0xff, 0xff)), M.octets(BASIC_CONSTRAINTS))) }, false)
  sameConstruction('a BOOLEAN of no byte', { tail: extensionsField(M.seq(M.oid('2.5.29.19'), M.der(0x01, Uint8Array.of()), M.octets(BASIC_CONSTRAINTS))) }, false)
})

describe('bit strings', () => {
  sameConstruction('a signature with 8 unused bits', { signature: M.der(0x03, Uint8Array.of(8, 1, 2, 3)) }, false)
  sameConstruction('a signature with 255 unused bits', { signature: M.der(0x03, Uint8Array.of(255, 1, 2, 3)) }, false)
  sameConstruction('a signature with 7 unused bits', { signature: M.der(0x03, Uint8Array.of(7, 1, 2, 3)) }, true, false)
  sameConstruction('an empty signature BIT STRING', { signature: M.der(0x03, Uint8Array.of()) }, false)
  sameConstruction('a signature of unused bits and no byte', { signature: M.der(0x03, Uint8Array.of(1)) }, true, false)
  const keyBits = (...bytes: number[]): Uint8Array => M.seq(M.seq(M.oid('1.2.840.10045.2.1'), M.oid('1.2.840.10045.3.1.7')), M.der(0x03, Uint8Array.from(bytes)))
  sameConstruction('a key with 8 unused bits', { spki: keyBits(8, 4, 1, 2) }, false)
  sameConstruction('an empty key BIT STRING', { spki: keyBits() }, false)
  sameConstruction('a key with 1 unused bit', { spki: keyBits(1, 4, 1, 2) }, true, false)
})

describe('the parameter of an algorithm, which is any one element', () => {
  sameConstruction('an end-of-contents marker in both algorithms', { algorithm: algorithmWith(Uint8Array.of(0, 0)) }, false)
  sameConstruction('an end-of-contents marker in the outer algorithm only', { outerAlgorithm: algorithmWith(Uint8Array.of(0, 0)) }, false)
  sameConstruction('an end-of-contents marker in the key algorithm', { spki: M.seq(M.seq(M.oid('1.2.840.10045.2.1'), Uint8Array.of(0, 0)), M.bits(Uint8Array.of(4, 1))) }, false)
  sameConstruction('tag 0 with a length of 2', { algorithm: algorithmWith(Uint8Array.of(0, 2, 1, 1)) }, true)
  sameConstruction('a NULL', { algorithm: algorithmWith(M.nul()) }, true)
  sameConstruction('a NULL with content', { algorithm: algorithmWith(M.der(0x05, Uint8Array.of(1))) }, false)
  sameConstruction('a BOOLEAN of two bytes', { algorithm: algorithmWith(M.der(0x01, Uint8Array.of(1, 1))) }, false)
  sameConstruction('an object identifier that is not minimal', { algorithm: algorithmWith(M.der(0x06, Uint8Array.of(0x80, 1))) }, false)
  sameConstruction('a BIT STRING with 9 unused bits', { algorithm: algorithmWith(M.der(0x03, Uint8Array.of(9, 1))) }, false)
  sameConstruction('an INTEGER with a needless zero', { algorithm: algorithmWith(M.der(0x02, Uint8Array.of(0, 1))) }, false)
  sameConstruction('an INTEGER with a needless ff', { algorithm: algorithmWith(M.der(0x02, Uint8Array.of(0xff, 0x80))) }, false)
  sameConstruction('an INTEGER of no byte', { algorithm: algorithmWith(M.der(0x02, Uint8Array.of())) }, false)
  sameConstruction('an INTEGER whose zero is needed', { algorithm: algorithmWith(M.der(0x02, Uint8Array.of(0, 0x80))) }, true)
  sameConstruction('a BMPString of odd length', { algorithm: algorithmWith(M.der(0x1e, Uint8Array.of(1, 1, 1))) }, false)
  sameConstruction('a UniversalString of a length that is no multiple of 4', { algorithm: algorithmWith(M.der(0x1c, Uint8Array.of(1, 2, 3))) }, false)
  sameConstruction('a SEQUENCE that is not constructed', { algorithm: algorithmWith(Uint8Array.of(0x10, 0)) }, false)
  sameConstruction('a SET that is not constructed', { algorithm: algorithmWith(Uint8Array.of(0x11, 1, 5)) }, false)
  sameConstruction('a constructed NULL', { algorithm: algorithmWith(Uint8Array.of(0x25, 0)) }, false)
  sameConstruction('a constructed INTEGER', { algorithm: algorithmWith(Uint8Array.of(0x22, 0)) }, false)
  sameConstruction('a constructed object identifier', { algorithm: algorithmWith(Uint8Array.of(0x26, 0)) }, false)
  sameConstruction('a second parameter', { algorithm: algorithmWith(M.nul(), M.nul()) }, false)
  sameConstruction('a SEQUENCE whose content is not read', { algorithm: algorithmWith(M.seq(M.der(0x01, Uint8Array.of(1, 2)), Uint8Array.of(0, 0))) }, true)
  sameConstruction('an application element', { algorithm: algorithmWith(Uint8Array.of(0x61, 2, 1, 1)) }, true)
})

describe('sequences with an element too many', () => {
  sameConstruction('a key that has a third element', { spki: M.seq(EC_SPKI.subarray(2), M.nul()) }, false)
  sameConstruction('a validity of three times', { validity: M.seq(M.time('260101000000Z'), M.time('360101000000Z'), M.time('360101000000Z')) }, false)
  sameConstruction('an attribute of three elements', { subject: M.seq(M.set(M.seq(M.oid('2.5.4.3'), M.str('utf8', 'x'), M.nul()))) }, false)
  sameConstruction('a certificate of four elements', { signature: Uint8Array.of(0x03, 0x01, 0x00, 0x05, 0x00) }, false)
})

describe('integers that are serials', () => {
  sameConstruction('an empty one', { serial: M.der(0x02, Uint8Array.of()) }, false)
  sameConstruction('one with a needless zero', { serial: M.der(0x02, Uint8Array.of(0, 1)) }, false)
})

describe('a seeded fuzz of mutated certificates', () => {
  it('reads here no certificate that Node refuses', () => {
    const base = rawCertificate({
      tail: extensionsField(extensionOf('2.5.29.19', BASIC_CONSTRAINTS, true), extensionOf('2.5.29.17', M.seq(M.implicit(2, Buffer.from('a.com')))), extensionOf('2.5.29.15', M.bits(Uint8Array.of(0x06), 1), true)),
      subject: M.name([{ oid: '2.5.4.3', value: 'victim.com' }, { oid: '2.5.4.10', kind: 'printable', value: 'Org' }]), spki: EC_SPKI, algorithm: ALGORITHM
    })
    let seed = 7
    const rand = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    const acceptedHere: string[] = []
    let refused = 0
    for (let at = 0; at < 6000; at++) {
      const bytes = Uint8Array.from(base)
      for (let edits = 1 + rand(3); edits > 0; edits--) {
        const place = rand(bytes.length)
        const kind = rand(4)
        if (kind === 0) bytes[place] = rand(256)
        else if (kind === 1) bytes[place] = bytes[place]! ^ (1 << rand(8))
        else if (kind === 2) bytes[place] = [0x00, 0x80, 0x81, 0xff, 0x30, 0xa0, 0x82, 0xa2, 0x04, 0x24][rand(10)]!
        else bytes[place] = (bytes[place]! + 1) & 0xff
      }
      let nodeRefuses = false
      try { new nodeCrypto.X509Certificate(bytes) } catch { nodeRefuses = true }
      if (!nodeRefuses) continue
      refused++
      try { new pageX509(bytes); acceptedHere.push(Buffer.from(bytes).toString('base64')) } catch { /* refused by both */ }
    }
    expect(refused).toBeGreaterThan(500)
    expect(acceptedHere).toEqual([])
  })
})
