// `crypto.ECDH`, `createECDH`, `ECDH.convertKey` and `getCurves` (polyfills/crypto-ecdh.ts): the class over elliptic
// answers as Node's does for every curve it has, every point format, encoding and argument, and its keys and secrets cross
// over with Node's own. Each case runs the shim's call and Node's through `outcomeOf` and compares what they did.

import { createECDH as nodeCreateECDH, ECDH as NodeECDH, getCurves as nodeGetCurves } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import crypto, { createECDH, ECDH, getCurves } from '../crypto.js'
import { OrivonShimError } from '../../errors.js'
import { outcomeOf } from './support/crypto-outcome.js'

/** What both classes answer to, typed loosely: Node's own declarations leave out `setPublicKey` and narrow every encoding. */
interface Ecdh {
  generateKeys: (...args: unknown[]) => any // eslint-disable-line @typescript-eslint/no-explicit-any
  computeSecret: (...args: unknown[]) => any // eslint-disable-line @typescript-eslint/no-explicit-any
  getPublicKey: (...args: unknown[]) => any // eslint-disable-line @typescript-eslint/no-explicit-any
  getPrivateKey: (...args: unknown[]) => any // eslint-disable-line @typescript-eslint/no-explicit-any
  setPublicKey: (...args: unknown[]) => unknown
  setPrivateKey: (...args: unknown[]) => unknown
}
const shimCreate = createECDH as unknown as (curve: unknown) => Ecdh
const realCreate = nodeCreateECDH as unknown as (curve: unknown) => Ecdh

const CURVES = ['prime192v1', 'prime256v1', 'secp224r1', 'secp256k1', 'secp384r1', 'secp521r1']
/** A private key as 32 big-endian bytes, short ones left-padded. */
const key = (hex: string): Buffer => Buffer.from(hex.padStart(64, '0'), 'hex')

interface Pair { shim: Ecdh, real: Ecdh }

/** The shim's ECDH and Node's of one curve, both given the same private key. */
function withKey (curve: string, privateKey: Buffer): Pair {
  const shim = shimCreate(curve)
  const real = realCreate(curve)
  shim.setPrivateKey(privateKey)
  real.setPrivateKey(privateKey)
  return { shim, real }
}

/** The same call on both halves of a pair, and the two outcomes, which must be one. */
function same (pair: Pair, label: string, call: (side: Ecdh) => unknown): void {
  expect(outcomeOf(() => call(pair.shim)), label).toEqual(outcomeOf(() => call(pair.real)))
}

describe('the ECDH class and createECDH', () => {
  it('has Node\'s shape: callable with and without new, its methods on the prototype, convertKey on the class', () => {
    expect(ECDH.name).toBe(NodeECDH.name)
    expect(ECDH.length).toBe(NodeECDH.length)
    expect(Object.keys(ECDH.prototype).sort()).toEqual(Object.keys(NodeECDH.prototype).sort())
    expect(Object.keys(ECDH).sort()).toEqual(Object.keys(NodeECDH).sort())
    expect(ECDH.convertKey.length).toBe(NodeECDH.convertKey.length)
    const made = shimCreate('secp256k1')
    expect(made).toBeInstanceOf(ECDH)
    expect(made.constructor).toBe(ECDH)
    expect(new ECDH('secp256k1')).toBeInstanceOf(ECDH)
    expect(ECDH('secp256k1')).toBeInstanceOf(ECDH)
    expect(Object.keys(made)).toEqual([])
    expect(crypto.ECDH).toBe(ECDH)
    expect(crypto.createECDH).toBe(createECDH)
    expect(crypto.getCurves).toBe(getCurves)
    expect(createECDH.length).toBe(1)
  })

  it('refuses a curve name as Node does: a type error for a name that is no string, and the same error for one OpenSSL does not have', () => {
    for (const curve of [undefined, null, 5, {}, 'foo', '', 'ed25519', 'secp256r1', 'P-256', 'PRIME256V1', 'SECP256K1', 'p-384', 'constructor', '__proto__']) {
      expect(outcomeOf(() => shimCreate(curve as string)), String(curve)).toEqual(outcomeOf(() => realCreate(curve as string)))
    }
  })

  it('refuses by name a curve OpenSSL has and the page does not', () => {
    for (const curve of ['secp192k1', 'brainpoolP256r1', 'sect283k1', 'SM2']) {
      expect(() => shimCreate(curve), curve).toThrow(OrivonShimError)
      expect(() => shimCreate(curve), curve).toThrow(`does not have the curve ${curve}`)
    }
  })

  it('calls a method on something that is no ECDH a type error, as Node does', () => {
    for (const method of ['getPublicKey', 'getPrivateKey', 'generateKeys', 'computeSecret', 'setPrivateKey', 'setPublicKey'] as const) {
      const call = (proto: object): unknown => ((proto as Record<string, (...args: unknown[]) => unknown>)[method] as (...args: unknown[]) => unknown).call({}, Buffer.alloc(1))
      expect(outcomeOf(() => call(ECDH.prototype)), method).toEqual(outcomeOf(() => call(NodeECDH.prototype)))
    }
  })
})

describe('the keys of each curve', () => {
  const PRIVATE_KEYS = ['01', '02', '0123456789abcdef0123456789abcdef0123456789abcdef', 'fe'.repeat(24)]

  it('make Node\'s public key, in each format and each encoding, from the same private key', () => {
    for (const curve of CURVES) {
      for (const hex of PRIVATE_KEYS) {
        const pair = withKey(curve, key(hex))
        for (const format of [undefined, null, '', 'uncompressed', 'compressed', 'hybrid', 'foo', 'COMPRESSED', 5]) {
          for (const encoding of [undefined, null, '', 'buffer', 'hex', 'HEX', 'base64', 'base64url', 'latin1', 'binary', 'ascii', 'ucs2', 'foo', 'BUFFER', 5]) {
            // Not 'utf8': the page's `buffer` package decodes bytes that are not UTF-8 into a different number of U+FFFD than Node does.
            same(pair, `${curve} ${hex.slice(0, 6)} ${String(format)} ${String(encoding)}`, (side) => side.getPublicKey(encoding as BufferEncoding, format as 'compressed'))
          }
        }
        for (const encoding of [undefined, '', 'buffer', 'hex', 'base64', 'foo', 'BUFFER', 5, 0]) {
          same(pair, `${curve} private ${String(encoding)}`, (side) => side.getPrivateKey(encoding as BufferEncoding))
        }
      }
    }
  })

  it('keep a private key as its bytes without their leading zeros, as Node does, and refuse the ones outside the order', () => {
    const edge = [Buffer.alloc(0), Buffer.alloc(32), Buffer.from([1]), Buffer.from([0, 0, 1]), Buffer.alloc(33, 1), Buffer.alloc(80, 255), Buffer.from('fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140', 'hex'),
      Buffer.from('fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141', 'hex'), Buffer.from('fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364142', 'hex'),
      Buffer.concat([Buffer.alloc(1), Buffer.alloc(31, 1)]), Buffer.concat([Buffer.alloc(8), key('05')])]
    for (const curve of CURVES) {
      for (const [index, privateKey] of edge.entries()) {
        const pair = { shim: shimCreate(curve), real: realCreate(curve) }
        same(pair, `${curve} edge ${String(index)} set`, (side) => (side.setPrivateKey(privateKey) as unknown) === side)
        same(pair, `${curve} edge ${String(index)} read`, (side) => side.getPrivateKey('hex'))
        same(pair, `${curve} edge ${String(index)} public`, (side) => side.getPublicKey('hex', 'compressed'))
      }
    }
  })

  it('read their private key in any form Node takes, and refuse the rest', () => {
    const material = key('0102')
    const forms: Array<[unknown, unknown?]> = [[material], [new Uint8Array(material)], [new DataView(new Uint8Array(material).buffer)], [new Uint8Array(material).buffer],
      [material.toString('hex'), 'hex'], [material.toString('base64'), 'base64'], ['abc'.padEnd(32, 'a')], ['01', 'buffer'], ['01', 'foo'], ['01', 'ucs2'], [5], [undefined], [null], [{}], [[1, 2]]]
    for (const [form, encoding] of forms) {
      const pair = { shim: shimCreate('secp256k1'), real: realCreate('secp256k1') }
      same(pair, `private ${String(encoding)}`, (side) => (side.setPrivateKey(form as Buffer, encoding as BufferEncoding) as unknown) === side)
      same(pair, `private ${String(encoding)} read`, (side) => side.getPrivateKey('hex'))
    }
  })

  it('draw a key of their own: generateKeys answers with the public key, two calls differ, and the pair agrees', () => {
    for (const curve of CURVES) {
      const shim = shimCreate(curve)
      const first = shim.generateKeys() as Buffer
      const shown = shim.getPublicKey()
      expect(Buffer.from(first).equals(Buffer.from(shown as Buffer)), curve).toBe(true)
      expect(Buffer.from(shim.generateKeys('hex', 'compressed') as string, 'hex').length, curve).toBe(1 + Math.ceil((shim.getPublicKey().length - 1) / 2))
      expect(Buffer.from(first).equals(Buffer.from(shim.generateKeys() as Buffer)), curve).toBe(false)
      const real = realCreate(curve)
      real.setPrivateKey(shim.getPrivateKey() as Buffer)
      expect(real.getPublicKey().equals(Buffer.from(shim.getPublicKey() as Buffer)), curve).toBe(true)
    }
    const empty = { shim: shimCreate('secp256k1'), real: realCreate('secp256k1') }
    for (const [encoding, format] of [['foo'], ['hex', 'foo'], [5]] as const) {
      same(empty, `generateKeys ${String(encoding)} ${String(format)}`, (side) => (side.generateKeys(encoding as BufferEncoding, format as 'compressed') as unknown) !== undefined)
    }
  })

  it('refuse to read a key they have not got, in Node\'s words', () => {
    const pair = { shim: shimCreate('secp256k1'), real: realCreate('secp256k1') }
    same(pair, 'public before any', (side) => side.getPublicKey())
    same(pair, 'private before any', (side) => side.getPrivateKey())
    same(pair, 'public before any, a wrong format', (side) => side.getPublicKey('hex', 'foo' as 'compressed'))
    same(pair, 'secret before any', (side) => side.computeSecret(shimCreate('secp256k1').generateKeys() as Buffer))
    const only = withKey('secp256k1', key('01'))
    const other = shimCreate('secp256k1')
    other.setPublicKey(only.shim.getPublicKey() as Buffer)
    const otherReal = realCreate('secp256k1')
    otherReal.setPublicKey(only.real.getPublicKey())
    same({ shim: other, real: otherReal }, 'private after only a public', (side) => side.getPrivateKey())
    same({ shim: other, real: otherReal }, 'secret with only a public', (side) => side.computeSecret(only.shim.getPublicKey() as Buffer))
  })
})

describe('setPublicKey', () => {
  it('takes a point in any of the three formats and refuses what is not on the curve, as Node does', () => {
    for (const curve of CURVES) {
      const source = withKey(curve, key('0102030405'))
      const points: unknown[] = [source.real.getPublicKey(), source.real.getPublicKey(null, 'compressed'), source.real.getPublicKey(null, 'hybrid'), source.real.getPublicKey('hex'),
        Buffer.from([0]), Buffer.alloc(0), Buffer.alloc(65, 1), Buffer.alloc(3, 1), Buffer.concat([Buffer.from([4]), Buffer.alloc(source.real.getPublicKey().length - 1, 255)]),
        Buffer.concat([Buffer.from([2]), Buffer.alloc(source.real.getPublicKey(null, 'compressed').length - 1, 255)]), 5, undefined, {}]
      for (const [index, point] of points.entries()) {
        const encoding = typeof point === 'string' ? 'hex' : undefined
        const pair = { shim: shimCreate(curve), real: realCreate(curve) }
        same(pair, `${curve} point ${String(index)} set`, (side) => (side.setPublicKey(point as Buffer, encoding) as unknown) === side)
        same(pair, `${curve} point ${String(index)} read`, (side) => side.getPublicKey('hex', 'compressed' as const))
      }
    }
  })

  it('keeps the private key it is given and leaves a pair that no longer agrees unusable, as Node does', () => {
    const one = withKey('secp256k1', key('01'))
    const two = withKey('secp256k1', key('02'))
    const pair = withKey('secp256k1', key('03'))
    pair.shim.setPublicKey(two.shim.getPublicKey() as Buffer)
    pair.real.setPublicKey(two.real.getPublicKey())
    same(pair, 'private kept', (side) => side.getPrivateKey('hex'))
    same(pair, 'public replaced', (side) => side.getPublicKey('hex'))
    same(pair, 'a mismatched pair computes nothing', (side) => side.computeSecret(one.real.getPublicKey()))
    pair.shim.setPrivateKey(key('04'))
    pair.real.setPrivateKey(key('04'))
    same(pair, 'the private key makes its own public again', (side) => side.getPublicKey('hex'))
    same(pair, 'and the pair computes', (side) => side.computeSecret(one.real.getPublicKey(), undefined, 'hex'))
  })
})

describe('computeSecret', () => {
  it('gives the same secret as Node, both ways, for every curve, in every format and encoding', () => {
    for (const curve of CURVES) {
      const mine = withKey(curve, key('0a0b0c0d0e0f'))
      const theirs = withKey(curve, key('0102030405060708090a'))
      for (const format of ['uncompressed', 'compressed', 'hybrid'] as const) {
        const publicOfTheirs = theirs.real.getPublicKey(null, format)
        const secret = mine.shim.computeSecret(publicOfTheirs) as Buffer
        expect(Buffer.from(secret).equals(mine.real.computeSecret(publicOfTheirs)), `${curve} ${format}`).toBe(true)
        expect(Buffer.from(secret).equals(theirs.real.computeSecret(mine.real.getPublicKey(null, format))), `${curve} ${format} crossing`).toBe(true)
      }
      for (const [input, output] of [['hex', 'hex'], ['base64', 'base64'], [undefined, 'latin1'], ['hex', 'buffer'], ['hex', undefined]] as const) {
        const publicOfTheirs = input === undefined ? theirs.real.getPublicKey() : theirs.real.getPublicKey(input)
        same(mine, `${curve} ${String(input)} ${String(output)}`, (side) => side.computeSecret(publicOfTheirs as Buffer, input as BufferEncoding, output as BufferEncoding))
      }
    }
  })

  it('pads the secret to the size of the field, and gives Node\'s errors for a key that is not a point, an encoding it does not know and a key of the wrong kind', () => {
    const mine = withKey('secp256k1', key('01'))
    const theirs = withKey('secp256k1', key('02'))
    const wrong = withKey('prime256v1', key('02'))
    const good = theirs.real.getPublicKey()
    const cases: Array<[string, unknown, unknown?, unknown?]> = [
      ['empty', Buffer.alloc(0)], ['garbage', Buffer.alloc(65, 4)], ['another curve', wrong.real.getPublicKey()], ['infinity', Buffer.from([0])],
      ['a string with no encoding', 'abc'], ['a number', 5], ['nothing', undefined], ['an unknown input encoding', good.toString('hex'), 'foo'], ['an unknown output encoding', good, undefined, 'foo'],
      ['an ArrayBuffer', new Uint8Array(good).buffer], ['a DataView', new DataView(new Uint8Array(good).buffer)], ['a Uint8Array', new Uint8Array(good)]
    ]
    for (const [label, other, inputEncoding, outputEncoding] of cases) {
      same(mine, label, (side) => side.computeSecret(other as Buffer, inputEncoding as BufferEncoding, outputEncoding as BufferEncoding))
    }
    for (const curve of CURVES) {
      const a = shimCreate(curve)
      const b = shimCreate(curve)
      a.generateKeys()
      b.generateKeys()
      expect(Buffer.from(a.computeSecret(b.getPublicKey() as Buffer) as Buffer).equals(Buffer.from(b.computeSecret(a.getPublicKey() as Buffer) as Buffer)), curve).toBe(true)
      const node = realCreate(curve)
      node.generateKeys()
      const nodePeer = realCreate(curve)
      nodePeer.generateKeys()
      expect((a.computeSecret(b.getPublicKey() as Buffer) as Buffer).length, curve).toBe(node.computeSecret(nodePeer.getPublicKey()).length)
    }
  })

  it('keeps the zeros at the front of a secret, so it has the size of the field whatever x is', () => {
    for (const curve of ['secp256k1', 'prime256v1', 'secp521r1']) {
      const peer = realCreate(curve)
      peer.generateKeys()
      // Node finds, natively and fast, a key whose secret with `peer` starts with a zero byte.
      const found = realCreate(curve)
      do { found.generateKeys() } while (found.computeSecret(peer.getPublicKey())[0] !== 0)
      const shim = shimCreate(curve)
      shim.setPrivateKey(found.getPrivateKey())
      const secret = shim.computeSecret(peer.getPublicKey()) as Buffer
      expect(secret[0], curve).toBe(0)
      expect(Buffer.from(secret).equals(found.computeSecret(peer.getPublicKey())), curve).toBe(true)
    }
  })
})

describe('ECDH.convertKey', () => {
  it('turns a public key into another format, with Node\'s checks, in the order Node makes them', () => {
    const source = withKey('secp256k1', key('01'))
    const whole = source.real.getPublicKey()
    const compressed = source.real.getPublicKey(null, 'compressed')
    const hybrid = source.real.getPublicKey(null, 'hybrid')
    const cases: unknown[][] = [
      [whole, 'secp256k1', null, 'hex', 'compressed'], [compressed, 'secp256k1', null, 'hex', 'uncompressed'], [hybrid, 'secp256k1', null, 'hex'], [compressed, 'secp256k1'],
      [compressed, 'secp256k1', undefined, undefined, 'hybrid'], [compressed.toString('hex'), 'secp256k1', 'hex', 'base64'], [compressed, 'secp256k1', 'hex'],
      [Buffer.alloc(33, 1), 'secp256k1'], [Buffer.alloc(0), 'secp256k1'], [Buffer.alloc(0), 'foo'], [Buffer.alloc(0), 5], [Buffer.alloc(0), 'secp256k1', null, null, 'foo'], [5, 'secp256k1'], [undefined, undefined], [whole],
      [whole, 'foo'], [whole, 5], [whole, 'secp256k1', null, null, 'foo'], [whole, 'secp256k1', null, 'foo'], [whole.toString('hex'), 'secp256k1', 'foo'], [new Uint8Array(whole), 'secp256k1', null, 'hex', 'compressed'],
      [new Uint8Array(whole).buffer, 'secp256k1', null, 'hex', 'compressed'], ['abc', 'secp256k1'], [whole, 'prime256v1'], [Buffer.from([0]), 'secp256k1'], [whole, 'secp256k1', null, 'buffer', 'compressed'],
      [whole, 'ed25519'], [whole, 'secp256r1'], [whole, 'SECP256K1']
    ]
    for (const [index, args] of cases.entries()) {
      expect(outcomeOf(() => (ECDH.convertKey as (...rest: unknown[]) => unknown)(...args)), `case ${String(index)}`).toEqual(outcomeOf(() => (NodeECDH.convertKey as (...rest: unknown[]) => unknown)(...args)))
    }
  })

  it('converts a key of every curve to every format as Node does', () => {
    for (const curve of CURVES) {
      const real = withKey(curve, key('0f0e0d0c')).real
      for (const [input, format] of [['uncompressed', 'compressed'], ['compressed', 'uncompressed'], ['hybrid', 'compressed'], ['uncompressed', 'hybrid']] as const) {
        const given = real.getPublicKey(null, input)
        expect(outcomeOf(() => ECDH.convertKey(given, curve, undefined, 'hex', format)), `${curve} ${input} to ${format}`).toEqual(outcomeOf(() => NodeECDH.convertKey(given, curve, undefined, 'hex', format)))
      }
    }
  })
})

describe('getCurves', () => {
  it('lists the curves createECDH has, sorted as Node sorts its list, each of them in Node\'s list', () => {
    expect(getCurves()).toEqual(CURVES)
    expect(getCurves()).toEqual([...getCurves()].sort())
    for (const curve of getCurves()) {
      expect(nodeGetCurves()).toContain(curve)
      expect(() => shimCreate(curve)).not.toThrow()
    }
  })

  it('answers with a new array each time, and ignores what it is handed, as Node does', () => {
    const first = getCurves()
    first.push('x')
    expect(getCurves()).toHaveLength(6)
    expect(getCurves()).not.toBe(getCurves())
    expect(getCurves.length).toBe(nodeGetCurves.length)
    expect((getCurves as (...args: unknown[]) => string[])(1)).toEqual(CURVES)
  })

  it('names every curve of OpenSSL\'s list that a refusal of createECDH tells apart from a name nothing has', () => {
    for (const curve of nodeGetCurves().filter((name) => !CURVES.includes(name))) {
      expect(() => shimCreate(curve), curve).toThrow(OrivonShimError)
    }
  })
})
