// The subjectAltName extension as OpenSSL reads it (`d2i_GENERAL_NAMES`): BER forms (indefinite lengths, constructed
// strings), the shapes of otherName, directoryName, ediPartyName and x400Address, a value it refuses (the certificate
// is then judged as Node judges it), and the conversion an SmtpUTF8Mailbox leaves on the names read after it. Every case
// runs against Node's class, and a seeded fuzz of mutated extensions does the same.

import { describe, expect, it } from 'vitest'
import * as nodeCrypto from 'node:crypto'
import * as M from './support/x509-maker.js'
import { type CertificateClass, nodeX509, outcome, pageX509 } from './support/x509-compare.js'

const ec = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })

const certificate = (san: Uint8Array): Uint8Array => M.makeCertificate({
  signer: ec.privateKey,
  signature: 'ecdsa-sha256',
  subject: [{ oid: '2.5.4.3', value: 'victim.com' }, { oid: '1.2.840.113549.1.9.1', kind: 'ia5', value: 'x@y.z' }],
  extensions: [M.rawExtension('2.5.29.17', san)]
}).der

const questions: Array<[string, (certificate: Record<string, any>) => unknown]> = [ // eslint-disable-line @typescript-eslint/no-explicit-any
  ['subjectAltName', (c) => c.subjectAltName],
  ['checkHost victim.com', (c) => c.checkHost('victim.com')],
  ['checkHost a.com', (c) => c.checkHost('a.com')],
  ['checkHost w.com', (c) => c.checkHost('x.w.com')],
  ['checkEmail x@y.z', (c) => c.checkEmail('x@y.z')],
  ['checkEmail e@a.com', (c) => c.checkEmail('e@a.com')],
  ['checkEmail bé@y.z', (c) => c.checkEmail('bé@y.z')],
  ['checkEmail ü@x.y', (c) => c.checkEmail('ü@x.y')],
  ['checkEmail latin-1 b\xe9@y.z', (c) => c.checkEmail('b\xe9@y.z')],
  ['checkEmail r@y.z', (c) => c.checkEmail('r@y.z')],
  ['checkIP 1.2.3.4', (c) => c.checkIP('1.2.3.4')],
  ['ca', (c) => c.ca]
]

/** What a program sees of a certificate whose subjectAltName is `san`, one entry per question. */
function observed (Certificate: CertificateClass, der: Uint8Array): Record<string, unknown> {
  const made = outcome(() => { void new Certificate(der); return 'constructed' })
  if (made.threw !== undefined) return { construct: made }
  const certificateObject = new Certificate(der)
  return { construct: made, ...Object.fromEntries(questions.map(([label, ask]) => [label, outcome(() => ask(certificateObject))])) }
}

const sameAsNode = (san: Uint8Array): void => {
  const der = certificate(san)
  expect(observed(pageX509, der)).toEqual(observed(nodeX509, der))
}

const dns = (text: string): Uint8Array => M.implicit(2, Buffer.from(text))
const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)
const SMTP = '1.3.6.1.5.5.7.8.9'
const smtp = (value: Uint8Array): Uint8Array => M.ctx(0, M.oid(SMTP), M.ctx(0, value))
const rfc822 = (text: Uint8Array | string): Uint8Array => M.implicit(1, typeof text === 'string' ? Buffer.from(text, 'latin1') : text)
const utf8 = (text: string): Uint8Array => M.str('utf8', text)
const name = (): Uint8Array => M.name([{ oid: '2.5.4.3', value: 'q' }])

describe('subjectAltName, BER forms', () => {
  const cases: Array<[string, Uint8Array]> = [
    ['one dNSName', M.seq(dns('a.com'))],
    ['a byte after the SEQUENCE', Uint8Array.from([...M.seq(dns('a.com')), 0])],
    ['an element after the SEQUENCE', Uint8Array.from([...M.seq(dns('a.com')), ...M.nul()])],
    ['a constructed dNSName', M.seq(M.der(0xa2, M.der(0x04, Buffer.from('a.com'))))],
    ['a constructed dNSName in two pieces', M.seq(M.der(0xa2, M.der(0x04, Buffer.from('a.')), M.der(0x04, Buffer.from('com'))))],
    ['a constructed dNSName holding a constructed piece', M.seq(M.der(0xa2, M.der(0x24, M.der(0x04, Buffer.from('a.com')))))],
    ['a constructed dNSName with a piece of another string type', M.seq(M.der(0xa2, M.der(0x16, Buffer.from('a.com'))))],
    ['a constructed dNSName with a context-tagged piece', M.seq(M.der(0xa2, M.der(0x80, Buffer.from('a.com'))))],
    ['an indefinite SEQUENCE', bytes(0x30, 0x80, ...dns('a.com'), 0, 0)],
    ['an indefinite constructed dNSName', M.seq(bytes(0xa2, 0x80, ...M.der(0x04, Buffer.from('a.com')), 0, 0))],
    ['an indefinite SEQUENCE holding an indefinite dNSName', bytes(0x30, 0x80, 0xa2, 0x80, ...M.der(0x04, Buffer.from('a.com')), 0, 0, 0, 0)],
    ['a non-minimal length', M.seq(bytes(0x82, 0x81, 0x05, ...Buffer.from('a.com')))],
    ['a SEQUENCE written with the primitive bit', Uint8Array.from([0x10, ...M.seq(dns('a.com')).subarray(1)])],
    ['a registeredID with a non-minimal arc', M.seq(dns('a.com'), M.implicit(8, bytes(0x2a, 0x80, 0x01)))],
    ['a registeredID', M.seq(dns('a.com'), M.implicit(8, bytes(0x2a, 0x03)))],
    ['a constructed registeredID', M.seq(dns('a.com'), M.der(0xa8, bytes(0x06, 0x01, 0x2a)))],
    ['an otherName holding a BMPString of odd length', M.seq(dns('a.com'), M.ctx(0, M.oid('1.2.3'), M.ctx(0, M.der(0x1e, bytes(1, 2, 3)))))],
    ['an otherName whose [0] holds two elements', M.seq(dns('a.com'), M.ctx(0, M.oid('1.2.3'), M.ctx(0, M.nul(), M.nul())))],
    ['an otherName whose [0] is empty', M.seq(dns('a.com'), M.ctx(0, M.oid('1.2.3'), M.ctx(0)))],
    ['an otherName with no value', M.seq(dns('a.com'), M.ctx(0, M.oid('1.2.3')))],
    ['an otherName holding a UTF8String', M.seq(dns('a.com'), M.ctx(0, M.oid('1.2.3'), M.ctx(0, utf8('x'))))],
    ['an otherName with a third element', M.seq(dns('a.com'), M.ctx(0, M.oid('1.2.3'), M.ctx(0, M.nul()), M.nul()))],
    ['an otherName whose type is not an OID', M.seq(dns('a.com'), M.ctx(0, M.nul(), M.ctx(0, M.nul())))],
    ['an otherName whose value is not [0]', M.seq(dns('a.com'), M.ctx(0, M.oid('1.2.3'), M.ctx(1, M.nul())))],
    ['an otherName written primitive', M.seq(dns('a.com'), M.der(0x80, bytes(1, 2)))],
    ['a directoryName followed by an INTEGER', M.seq(dns('a.com'), M.ctx(4, name(), M.int(5n)))],
    ['an empty directoryName', M.seq(dns('a.com'), M.ctx(4))],
    ['a directoryName', M.seq(dns('a.com'), M.ctx(4, name()))],
    ['a directoryName holding a NULL', M.seq(dns('a.com'), M.ctx(4, M.nul()))],
    ['a directoryName written primitive', M.seq(dns('a.com'), M.der(0x84, name()))],
    ['an ediPartyName holding an INTEGER', M.seq(dns('a.com'), M.ctx(5, M.int(5n)))],
    ['an ediPartyName', M.seq(dns('a.com'), M.ctx(5, M.ctx(1, utf8('p'))))],
    ['an ediPartyName with an assigner', M.seq(dns('a.com'), M.ctx(5, M.ctx(0, M.str('printable', 'a')), M.ctx(1, utf8('p'))))],
    ['an ediPartyName with no party', M.seq(dns('a.com'), M.ctx(5, M.ctx(0, M.str('printable', 'a'))))],
    ['an empty ediPartyName', M.seq(dns('a.com'), M.ctx(5))],
    ['an ediPartyName whose party is an IA5String', M.seq(dns('a.com'), M.ctx(5, M.ctx(1, M.str('ia5', 'p'))))],
    ['an ediPartyName whose party is not UTF-8', M.seq(dns('a.com'), M.ctx(5, M.ctx(1, M.der(0x0c, bytes(0xff)))))],
    ['an ediPartyName written primitive', M.seq(dns('a.com'), M.der(0x85, bytes(1)))],
    ['an x400Address of junk', M.seq(dns('a.com'), M.ctx(3, bytes(0xff, 0xff)))],
    ['an empty x400Address', M.seq(dns('a.com'), M.ctx(3))],
    ['an x400Address written primitive', M.seq(dns('a.com'), M.der(0x83, bytes(1)))],
    ['an iPAddress', M.seq(M.implicit(7, bytes(1, 2, 3, 4)))],
    ['a constructed iPAddress', M.seq(dns('a.com'), M.der(0xa7, M.der(0x04, bytes(1, 2, 3, 4))))],
    ['a constructed rfc822Name', M.seq(M.der(0xa1, M.der(0x04, Buffer.from('e@a.com'))))],
    ['a choice tag that does not exist', M.seq(dns('a.com'), bytes(0x89, 0))],
    ['a universal element', M.seq(dns('a.com'), M.nul())],
    ['an empty SEQUENCE', M.seq()],
    ['an empty value', bytes()],
    ['a NULL', M.nul()],
    ['a SEQUENCE written primitive and empty', bytes(0x10, 0)],
    ['an empty dNSName', M.seq(dns(''))],
    ['a dNSName with a NUL byte', M.seq(dns('a\0b.com'))]
  ]
  it.each(cases)('is Node\'s for %s', (_label, san) => { sameAsNode(san) })
})

describe('an SmtpUTF8Mailbox and the rfc822Names around it', () => {
  const cases: Array<[string, Uint8Array]> = [
    ['an rfc822Name in UTF-8 after one', M.seq(smtp(utf8('ü@x.y')), rfc822(Buffer.from('bé@y.z')))],
    ['an rfc822Name in Latin-1 after one', M.seq(smtp(utf8('ü@x.y')), rfc822('b\xe9@y.z'))],
    ['an rfc822Name in UTF-8 before one', M.seq(rfc822(Buffer.from('bé@y.z')), smtp(utf8('ü@x.y')))],
    ['an rfc822Name in Latin-1 before one', M.seq(rfc822('b\xe9@y.z'), smtp(utf8('ü@x.y')))],
    ['a mailbox that is an IA5String', M.seq(smtp(M.str('ia5', 'q@y.z')))],
    ['a mailbox that is a UTF8String', M.seq(smtp(utf8('q@y.z')))],
    ['a mailbox that is not valid UTF-8', M.seq(smtp(M.der(0x0c, bytes(0xff, 0x40, 0x79))))],
    ['an empty mailbox', M.seq(smtp(utf8('')))],
    ['a constructed mailbox', M.seq(smtp(M.der(0x2c, M.der(0x04, Buffer.from('q@')), M.der(0x04, Buffer.from('y.z')))))],
    ['an otherName of another type holding a UTF8String', M.seq(M.ctx(0, M.oid('1.2.3'), M.ctx(0, utf8('q@y.z'))))],
    ['an ASCII rfc822Name after a mailbox', M.seq(smtp(utf8('q@y.z')), rfc822('r@y.z'))],
    ['an upper-case rfc822Name after a mailbox', M.seq(smtp(utf8('ü@x.y')), rfc822('R@Y.Z'))],
    ['a mailbox of the Microsoft UPN type', M.seq(M.ctx(0, M.oid('1.3.6.1.4.1.311.20.2.3'), M.ctx(0, utf8('u@x'))), M.ctx(5, M.ctx(0, M.str('printable', 'a')), M.ctx(1, utf8('p'))), M.ctx(3, bytes(1, 2)))]
  ]
  it.each(cases)('is Node\'s for %s', (_label, san) => { sameAsNode(san) })

  it('checks a name in Latin-1 after a mailbox as Node does: the name is converted to UTF-8 first', () => {
    const der = certificate(M.seq(smtp(utf8('ü@x.y')), rfc822('b\xe9@y.z')))
    const asked = (Certificate: CertificateClass): unknown[] => ['bé@y.z', 'b\xe9@y.z', 'ü@x.y'].map((address) => outcome(() => new Certificate(der).checkEmail(address)))
    expect(asked(pageX509)).toEqual(asked(nodeX509))
    expect(asked(nodeX509)[0]).toEqual({ returned: 'b\xe9@y.z' })
  })
})

describe('a subjectAltName OpenSSL refuses', () => {
  it('leaves the certificate as Node treats it: the subject is what a host or an address is checked against', () => {
    const der = certificate(M.seq(dns('a.com'), M.ctx(3, bytes(0xff, 0xff))))
    const node = new nodeX509(der)
    const page = new pageX509(der)
    expect(outcome(() => page.checkHost('victim.com'))).toEqual(outcome(() => node.checkHost('victim.com')))
    expect(outcome(() => page.checkHost('a.com'))).toEqual(outcome(() => node.checkHost('a.com')))
    expect(outcome(() => page.subjectAltName)).toEqual(outcome(() => node.subjectAltName))
  })
})

describe('mutated subjectAltName extensions', () => {
  const pieces: Uint8Array[][] = [
    [dns('a.com'), dns('*.w.com'), rfc822('e@a.com'), M.implicit(7, bytes(1, 2, 3, 4)), M.implicit(6, Buffer.from('http://x'))],
    [dns('a.com'), M.ctx(4, M.name([{ oid: '2.5.4.3', value: 'q' }, { oid: '2.5.4.10', kind: 'printable', value: 'O' }])), M.implicit(8, bytes(0x2a, 3))],
    [smtp(utf8('ü@x.y')), rfc822('b\xe9@y.z'), rfc822('x@y.z')],
    [M.ctx(0, M.oid('1.3.6.1.4.1.311.20.2.3'), M.ctx(0, utf8('u@x'))), M.ctx(5, M.ctx(0, M.str('printable', 'a')), M.ctx(1, utf8('p'))), M.ctx(3, bytes(1, 2))],
    [M.der(0xa2, M.der(0x04, Buffer.from('a.')), M.der(0x04, Buffer.from('com'))), M.der(0xa1, M.der(0x24, M.der(0x04, Buffer.from('e@a.com')))), M.der(0xa7, M.der(0x04, bytes(1, 2, 3, 4)))]
  ]
  const WRAPPERS = 4
  const wrap = (items: Uint8Array[], mode: number): Uint8Array => {
    const body = Buffer.concat(items)
    if (mode === 0) return M.seq(...items)
    if (mode === 1) return Uint8Array.from([0x30, 0x80, ...body, 0, 0])
    if (mode === 2) return Uint8Array.from([0x10, ...M.seq(...items).subarray(1)])
    return Uint8Array.from([0x30, 0x81, body.length, ...body])
  }
  const TAGS = [0x00, 0x80, 0x81, 0xff, 0x30, 0xa0, 0xa2, 0x04, 0x24, 0x0c, 0x2c, 0x01, 0x02, 0x05, 0x06, 0x16]

  function mutated (seed: number): () => Uint8Array {
    let state = seed
    const rand = (below: number): number => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state % below }
    return () => {
      const items = pieces[rand(pieces.length)]!.filter(() => rand(4) !== 0)
      const out = Array.from(wrap(items.length > 0 ? items : pieces[0]!, rand(8) === 0 ? 1 + rand(WRAPPERS - 1) : 0))
      for (let edits = rand(4); edits > 0; edits--) {
        const at = rand(out.length)
        const kind = rand(6)
        if (kind === 0) out[at] = rand(256)
        else if (kind === 1) out[at]! ^= 1 << rand(8)
        else if (kind === 2) out[at] = TAGS[rand(TAGS.length)]!
        else if (kind === 3) out.splice(at, 1)
        else if (kind === 4) out.splice(at, 0, [0x00, 0x80, 0x04, 0x30, 0x05][rand(5)]!)
        else out[at] = (out[at]! + 1) & 0xff
      }
      return Uint8Array.from(out)
    }
  }

  it.each([2, 3, 4])('reads and answers as Node does (seed %d)', (seed) => {
    const next = mutated(seed)
    let read = 0
    for (let count = 0; count < 500; count++) {
      const san = next()
      const der = certificate(san)
      const page = observed(pageX509, der)
      const node = observed(nodeX509, der)
      expect(page, Buffer.from(san).toString('hex')).toEqual(node)
      if ((node.subjectAltName as { returned?: unknown } | undefined)?.returned !== '(undefined)') read++
    }
    // A fuzz in which OpenSSL refuses everything would prove nothing.
    expect(read).toBeGreaterThan(50)
  })
})
