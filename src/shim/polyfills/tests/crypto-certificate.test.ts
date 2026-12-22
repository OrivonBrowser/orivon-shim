// `crypto.Certificate` of the page, held to Node's own: the three calls on a SPKAC (the signed public key and challenge of an
// HTML `<keygen>` element), as static and as instance members, over a corpus of SPKACs built here and signed by Node (RSA
// PKCS#1 v1.5 with every digest the table pairs with it, RSA-PSS with its parameters, ECDSA, Ed25519, every kind of
// challenge, signatures that are wrong, keys that do not read, base64 text as OpenSSL reads it) and over the arguments
// Node takes. Each call gives Node's answer, or Node's error. What the page cannot compute (SHA-3 and SHA-512/t
// signatures, keys of types it does not hold) is refused by name, and the test says where.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'

type Call = (spkac?: unknown, encoding?: unknown) => unknown
interface CertificateApi {
  new (): CertificateApi
  (): CertificateApi
  verifySpkac: Call
  exportPublicKey: Call
  exportChallenge: Call
  prototype: Record<string, Call>
  [member: string]: unknown
}
const shim = (page as unknown as { Certificate: CertificateApi }).Certificate
const real = (nodeCrypto as unknown as { Certificate: CertificateApi }).Certificate
const MEMBERS = ['verifySpkac', 'exportChallenge', 'exportPublicKey'] as const

/** What a value comes to in a comparison. */
function shown (value: unknown): string {
  if (value instanceof Uint8Array) return `${(value.constructor as { name: string }).name} ${Buffer.from(value).toString('hex')}`
  return typeof value === 'string' ? JSON.stringify(value) : String(value)
}

function outcome (call: () => unknown): string {
  try {
    return `returns ${shown(call())}`
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    return `throws ${(error as Error).constructor.name} ${String(code)} ${message}`
  }
}

/** The three calls on one argument, each as a static member and as a member of an instance, in one text. */
function allCalls (api: CertificateApi, spkac: unknown, encoding?: unknown): string {
  const instance = new api()
  return MEMBERS.map((member) => `${member}: ${outcome(() => api[member](spkac, encoding))} / ${outcome(() => instance[member]!(spkac, encoding))}`).join('\n')
}

// ---------------------------------------------------------------------------------------------------- building SPKACs

const length = (size: number): Buffer => {
  if (size < 0x80) return Buffer.from([size])
  const bytes: number[] = []
  for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 255)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}
const element = (tag: number, body: Buffer): Buffer => Buffer.concat([Buffer.from([tag]), length(body.length), body])
const seq = (...parts: Buffer[]): Buffer => element(0x30, Buffer.concat(parts))
function oid (text: string): Buffer {
  const [first, second, ...rest] = text.split('.').map(Number) as [number, number, ...number[]]
  const bytes = [first * 40 + second]
  for (const part of rest) {
    const group = [part & 127]
    for (let more = part >> 7; more > 0; more >>= 7) group.unshift((more & 127) | 128)
    bytes.push(...group)
  }
  return element(6, Buffer.from(bytes))
}
const NULL = element(5, Buffer.alloc(0))
const bitString = (bytes: Buffer): Buffer => element(3, Buffer.concat([Buffer.from([0]), bytes]))
const integer = (value: number): Buffer => element(2, Buffer.from(value < 128 ? [value] : [0, value]))

const SIGNATURE = {
  md5: '1.2.840.113549.1.1.4', sha1: '1.2.840.113549.1.1.5', sha224: '1.2.840.113549.1.1.14', sha256: '1.2.840.113549.1.1.11', sha384: '1.2.840.113549.1.1.12',
  sha512: '1.2.840.113549.1.1.13', ripemd160: '1.3.36.3.3.1.2', ecSha1: '1.2.840.10045.4.1', ecSha224: '1.2.840.10045.4.3.1', ecSha256: '1.2.840.10045.4.3.2',
  ecSha384: '1.2.840.10045.4.3.3', ecSha512: '1.2.840.10045.4.3.4', ed25519: '1.3.101.112', pss: '1.2.840.113549.1.1.10'
}
const HASH = { md5: '1.2.840.113549.2.5', sha1: '1.3.14.3.2.26', sha224: '2.16.840.1.101.3.4.2.4', sha256: '2.16.840.1.101.3.4.2.1', sha384: '2.16.840.1.101.3.4.2.2', sha512: '2.16.840.1.101.3.4.2.3', ripemd160: '1.3.36.3.2.1' }

interface Parts {
  /** The key the SPKAC carries, as a SPKI, or the key pair to take it from. */
  spki: Buffer
  challenge?: Buffer | string
  challengeTag?: number
  signatureOid: string
  /** `null` writes an ASN.1 NULL, `none` nothing, a buffer is the parameters. */
  parameters?: 'null' | 'none' | Buffer
  sign: (signed: Buffer) => Buffer
  tamper?: (signature: Buffer) => Buffer
}

/** One SPKAC as base64 text. */
function spkac (parts: Parts): string {
  const challenge = typeof parts.challenge === 'string' ? Buffer.from(parts.challenge, 'latin1') : (parts.challenge ?? Buffer.from('hello'))
  const signed = seq(parts.spki, element(parts.challengeTag ?? 22, challenge))
  const parameters = parts.parameters === 'none' ? Buffer.alloc(0) : parts.parameters === undefined || parts.parameters === 'null' ? NULL : parts.parameters
  const signature = (parts.tamper ?? ((bytes) => bytes))(parts.sign(signed))
  return seq(signed, seq(oid(parts.signatureOid), parameters), bitString(signature)).toString('base64')
}

const spkiOf = (pair: { publicKey: nodeCrypto.KeyObject }): Buffer => pair.publicKey.export({ format: 'der', type: 'spki' })
const signer = (algorithm: string | null, pair: { privateKey: nodeCrypto.KeyObject }, options: object = {}) => (signed: Buffer): Buffer => nodeCrypto.sign(algorithm, signed, { key: pair.privateKey, ...options })

const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const rsa1024 = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
const ecKeys = Object.fromEntries(['P-256', 'P-384', 'P-521', 'secp256k1'].map((namedCurve) => [namedCurve, nodeCrypto.generateKeyPairSync('ec', { namedCurve })]))
const ed = nodeCrypto.generateKeyPairSync('ed25519')
const x = nodeCrypto.generateKeyPairSync('x25519')
const pssFree = nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength: 2048 })
const pssRestricted = nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength: 2048, hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha256', saltLength: 32 } as never) as unknown as nodeCrypto.KeyPairKeyObjectResult
const PSS = nodeCrypto.constants.RSA_PKCS1_PSS_PADDING

const rsaSpkac = (overrides: Partial<Parts> & { digest?: keyof typeof HASH } = {}): string => {
  const digest = overrides.digest ?? 'sha256'
  return spkac({ spki: spkiOf(rsa), signatureOid: SIGNATURE[digest], sign: signer(digest, rsa), ...overrides })
}

/** The PSS parameters of an AlgorithmIdentifier: hash, mask-generation hash and salt, each written only where it is not the default. */
function pssParameters (hash: keyof typeof HASH, mgf: keyof typeof HASH, salt: number, options: { trailer?: number, mgfOid?: string, hashWithoutNull?: boolean } = {}): Buffer {
  const hashId = (name: keyof typeof HASH): Buffer => options.hashWithoutNull === true ? seq(oid(HASH[name])) : seq(oid(HASH[name]), NULL)
  const fields: Buffer[] = []
  if (hash !== 'sha1') fields.push(element(0xa0, hashId(hash)))
  if (mgf !== 'sha1') fields.push(element(0xa1, seq(oid(options.mgfOid ?? '1.2.840.113549.1.1.8'), hashId(mgf))))
  if (salt !== 20) fields.push(element(0xa2, integer(salt)))
  if (options.trailer !== undefined) fields.push(element(0xa3, integer(options.trailer)))
  return seq(...fields)
}

// ---------------------------------------------------------------------------------------------------- the corpus

const SPKI_RSA = spkiOf(rsa)
const withGarbageSignature = (spki: Buffer, signatureOid = SIGNATURE.sha256, parameters: Parts['parameters'] = 'null'): string => spkac({ spki, signatureOid, parameters, sign: () => Buffer.alloc(256, 7) })
const keyBits = (body: Buffer, algorithm: Buffer): Buffer => seq(algorithm, bitString(body))
const RSA_ALGORITHM = seq(oid('1.2.840.113549.1.1.1'), NULL)

const ecSpki = spkiOf(ecKeys['P-256']!)
const ecPoint = ecSpki.subarray(ecSpki.length - 65)
const ecAlgorithm = ecSpki.subarray(4, ecSpki.length - 65 - 3)

const CORPUS: Array<[string, string]> = [
  ...(['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'ripemd160'] as const).map((digest): [string, string] => [`RSA with ${digest}`, rsaSpkac({ digest })]),
  ['RSA sha256 with no parameters', rsaSpkac({ parameters: 'none' })],
  ['RSA sha256 with an end-of-contents marker for its parameter', rsaSpkac({ parameters: Buffer.from([0, 0]) })],
  ['RSA sha256 with a NULL that has content', rsaSpkac({ parameters: Buffer.from([5, 1, 0]) })],
  ['RSA sha256 with a BOOLEAN of two bytes for its parameter', rsaSpkac({ parameters: Buffer.from([1, 2, 1, 1]) })],
  ['RSA sha256 with an object identifier that is not minimal for its parameter', rsaSpkac({ parameters: Buffer.from([6, 2, 0x80, 1]) })],
  ['RSA sha256 with an INTEGER that has a needless zero for its parameter', rsaSpkac({ parameters: Buffer.from([2, 2, 0, 1]) })],
  ['RSA sha256 whose signature used sha384', rsaSpkac({ signatureOid: SIGNATURE.sha384 })],
  ['RSA key with an ECDSA algorithm', rsaSpkac({ signatureOid: SIGNATURE.ecSha256 })],
  ['RSA key with an unknown algorithm', rsaSpkac({ signatureOid: '1.2.3.4' })],
  ['RSA key with a SHA-512/256 algorithm, which Node does not verify', rsaSpkac({ signatureOid: '1.2.840.113549.1.1.16', sign: signer('sha512-256', rsa) })],
  ['RSA key signed by another key', rsaSpkac({ sign: signer('sha256', rsa1024) })],
  ['RSA 1024', spkac({ spki: spkiOf(rsa1024), signatureOid: SIGNATURE.sha1, sign: signer('sha1', rsa1024) })],
  ['an empty challenge', rsaSpkac({ challenge: '' })],
  ['a challenge with a Latin-1 letter', rsaSpkac({ challenge: 'caf\xe9' })],
  ['a challenge of UTF-8 bytes', rsaSpkac({ challenge: Buffer.from('caf\xe9') })],
  ['a challenge with a NUL', rsaSpkac({ challenge: Buffer.from('a\0b') })],
  ['a challenge of 300 bytes', rsaSpkac({ challenge: Buffer.alloc(300, 65) })],
  ...[19, 12, 22, 20, 4, 30, 28].map((tag): [string, string] => [`a challenge of tag ${tag}`, rsaSpkac({ challengeTag: tag })]),
  ['a challenge of UTF8String with high bytes', rsaSpkac({ challengeTag: 12, challenge: Buffer.from('caf\xe9') })],
  ['a tampered signature', rsaSpkac({ tamper: (signature) => { const changed = Buffer.from(signature); changed[5] = changed[5]! ^ 1; return changed } })],
  ['a short signature', rsaSpkac({ tamper: (signature) => signature.subarray(1) })],
  ['a long signature', rsaSpkac({ tamper: (signature) => Buffer.concat([Buffer.from([0]), signature]) })],
  ...['P-256', 'P-384', 'P-521', 'secp256k1'].flatMap((curve): Array<[string, string]> => {
    const pair = ecKeys[curve]!
    const digests = curve === 'P-256' ? (['Sha1', 'Sha224', 'Sha256', 'Sha384', 'Sha512'] as const) : (['Sha256'] as const)
    return [
      ...digests.map((digest): [string, string] => [`ECDSA ${curve} with ${digest}`, spkac({ spki: spkiOf(pair), signatureOid: SIGNATURE[`ec${digest}`], parameters: 'none', sign: signer(digest.toLowerCase(), pair) })]),
      [`ECDSA ${curve} with an RSA algorithm`, spkac({ spki: spkiOf(pair), signatureOid: SIGNATURE.sha256, sign: signer('sha256', pair) })],
      [`ECDSA ${curve} with a NULL parameter`, spkac({ spki: spkiOf(pair), signatureOid: SIGNATURE.ecSha256, sign: signer('sha256', pair) })]
    ]
  }),
  ['Ed25519', spkac({ spki: spkiOf(ed), signatureOid: SIGNATURE.ed25519, parameters: 'none', sign: signer(null, ed) })],
  ['Ed25519 with a NULL parameter', spkac({ spki: spkiOf(ed), signatureOid: SIGNATURE.ed25519, sign: signer(null, ed) })],
  ['an Ed25519 key with an RSA algorithm', spkac({ spki: spkiOf(ed), signatureOid: SIGNATURE.sha256, sign: () => Buffer.alloc(64) })],
  ['an X25519 key', spkac({ spki: spkiOf(x), signatureOid: SIGNATURE.ed25519, parameters: 'none', sign: () => Buffer.alloc(64) })],
  ...([['sha256', 'sha256', 32], ['sha1', 'sha1', 20], ['sha256', 'sha1', 32], ['sha384', 'sha384', 48], ['sha256', 'sha256', 0], ['sha256', 'sha256', 20], ['sha512', 'sha512', 64]] as const).map(([hash, mgf, salt]): [string, string] =>
    [`RSA-PSS signature with ${hash}, mask ${mgf} and salt ${salt}`, spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: pssParameters(hash, mgf, salt), sign: signer(hash, rsa, { padding: PSS, saltLength: salt }) })]),
  ['RSA-PSS with no parameters', spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: 'none', sign: signer('sha1', rsa, { padding: PSS, saltLength: 20 }) })],
  ['RSA-PSS with a NULL parameter', spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: 'null', sign: signer('sha1', rsa, { padding: PSS, saltLength: 20 }) })],
  ['RSA-PSS with empty parameters', spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: seq(), sign: signer('sha1', rsa, { padding: PSS, saltLength: 20 }) })],
  ['RSA-PSS with a salt it did not use', spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: pssParameters('sha256', 'sha256', 20), sign: signer('sha256', rsa, { padding: PSS, saltLength: 32 }) })],
  ['RSA-PSS with a trailer of 1', spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: pssParameters('sha256', 'sha256', 32, { trailer: 1 }), sign: signer('sha256', rsa, { padding: PSS, saltLength: 32 }) })],
  ['RSA-PSS with a trailer of 2', spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: pssParameters('sha256', 'sha256', 32, { trailer: 2 }), sign: signer('sha256', rsa, { padding: PSS, saltLength: 32 }) })],
  ['RSA-PSS with a wrong mask algorithm', spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: pssParameters('sha256', 'sha256', 32, { mgfOid: '1.2.840.113549.1.1.9' }), sign: signer('sha256', rsa, { padding: PSS, saltLength: 32 }) })],
  ['RSA-PSS with hashes that carry no NULL', spkac({ spki: SPKI_RSA, signatureOid: SIGNATURE.pss, parameters: pssParameters('sha256', 'sha256', 32, { hashWithoutNull: true }), sign: signer('sha256', rsa, { padding: PSS, saltLength: 32 }) })],
  ['RSA-PSS with its fields out of order', spkac({
    spki: SPKI_RSA, signatureOid: SIGNATURE.pss, sign: signer('sha256', rsa, { padding: PSS, saltLength: 32 }),
    parameters: seq(element(0xa2, integer(32)), element(0xa0, seq(oid(HASH.sha256), NULL)), element(0xa1, seq(oid('1.2.840.113549.1.1.8'), seq(oid(HASH.sha256), NULL))))
  })],
  ['RSA-PSS key with a PSS signature of its parameters', spkac({ spki: spkiOf(pssRestricted), signatureOid: SIGNATURE.pss, parameters: pssParameters('sha256', 'sha256', 32), sign: signer('sha256', pssRestricted, { padding: PSS, saltLength: 32 }) })],
  ['RSA-PSS key with a PSS signature of other parameters', spkac({ spki: spkiOf(pssRestricted), signatureOid: SIGNATURE.pss, parameters: pssParameters('sha384', 'sha384', 32), sign: signer('sha256', pssRestricted, { padding: PSS, saltLength: 32 }) })],
  ['RSA-PSS key with a PSS signature of a shorter salt', spkac({ spki: spkiOf(pssRestricted), signatureOid: SIGNATURE.pss, parameters: pssParameters('sha256', 'sha256', 20), sign: signer('sha256', pssRestricted, { padding: PSS, saltLength: 32 }) })],
  ['an unrestricted RSA-PSS key with a PSS signature', spkac({ spki: spkiOf(pssFree), signatureOid: SIGNATURE.pss, parameters: pssParameters('sha256', 'sha256', 32), sign: signer('sha256', pssFree, { padding: PSS, saltLength: 32 }) })],
  ['an unrestricted RSA-PSS key with an RSA algorithm', spkac({ spki: spkiOf(pssFree), signatureOid: SIGNATURE.sha256, sign: signer('sha256', pssFree, { padding: PSS, saltLength: 32 }) })],
  ['a key that is a valid structure with a garbage signature', withGarbageSignature(SPKI_RSA)],
  ['an RSA algorithm with bits that are no key', withGarbageSignature(keyBits(Buffer.from('hello'), RSA_ALGORITHM))],
  ['an RSA algorithm with empty bits', withGarbageSignature(keyBits(Buffer.alloc(0), RSA_ALGORITHM))],
  ['an unknown key algorithm', withGarbageSignature(keyBits(Buffer.from('hello'), seq(oid('1.2.3.4'), NULL)))],
  ['an EC algorithm with no curve', withGarbageSignature(keyBits(Buffer.from('hello'), seq(oid('1.2.840.10045.2.1'))))],
  ...([['a NULL', NULL], ['an INTEGER', integer(1)], ['an empty SEQUENCE', seq()], ['an OCTET STRING', element(4, Buffer.alloc(3))]] as const).map(([what, parameters]): [string, string] =>
    [`an EC algorithm whose curve is ${what}`, withGarbageSignature(keyBits(ecPoint, seq(oid('1.2.840.10045.2.1'), parameters)))]),
  ['an EC point that is not on the curve', withGarbageSignature(keyBits(Buffer.alloc(65, 4), ecAlgorithm))],
  ['an EC point that is compressed', withGarbageSignature(keyBits(Buffer.concat([Buffer.from([2 + (ecPoint[64]! & 1)]), ecPoint.subarray(1, 33)]), ecAlgorithm))],
  ['an EC point that is hybrid', withGarbageSignature(keyBits(Buffer.concat([Buffer.from([6 + (ecPoint[64]! & 1)]), ecPoint.subarray(1)]), ecAlgorithm))],
  ['an Ed25519 key of 5 bytes', withGarbageSignature(keyBits(Buffer.alloc(5, 1), seq(oid('1.3.101.112'))))],
  ['an Ed25519 key of 32 arbitrary bytes', withGarbageSignature(keyBits(Buffer.alloc(32, 1), seq(oid('1.3.101.112'))))],
  ['a key BIT STRING with unused bits', withGarbageSignature(seq(seq(oid('1.3.101.112')), element(3, Buffer.concat([Buffer.from([3]), Buffer.alloc(32, 1)]))))],
  ['a key that is not a SEQUENCE', withGarbageSignature(element(4, Buffer.alloc(10)))],
  ['a key that is an empty SEQUENCE', withGarbageSignature(seq())],
  ['a key that is one element', withGarbageSignature(seq(seq(oid('1.2.3.4'))))],
  ['an RSA algorithm with no parameters', withGarbageSignature(keyBits(SPKI_RSA.subarray(SPKI_RSA.length - 270), seq(oid('1.2.840.113549.1.1.1'))))],
  ['an RSA key of PKCS#1 bytes', withGarbageSignature(keyBits(rsa.publicKey.export({ format: 'der', type: 'pkcs1' }), seq(oid('1.2.840.113549.1.1.1'))))]
]

const ONE = rsaSpkac()

describe('Certificate answers a corpus of SPKACs as Node does', () => {
  it.each(CORPUS)('%s', (_label, text) => {
    const mine = allCalls(shim, text)
    expect(mine).toBe(allCalls(real, text))
    expect(allCalls(shim, Buffer.from(text))).toBe(allCalls(real, Buffer.from(text)))
  })

  it('has a corpus that holds every kind of answer', () => {
    const answers = (member: typeof MEMBERS[number]): string[] => [...new Set(CORPUS.map(([, text]) => outcome(() => real[member](text)).replace(/ [0-9a-f]+$/, '').trim()))].sort()
    expect(answers('verifySpkac')).toEqual(['returns false', 'returns true'])
    expect(answers('exportPublicKey')).toEqual(['returns ""', 'returns Buffer'])
    expect(answers('exportChallenge')).toEqual(['returns ""', 'returns Buffer'])
  })
})

describe('Certificate reads the base64 text as OpenSSL does', () => {
  const grid: Array<[string, string]> = [
    ['empty', ''], ['four characters that are no structure', 'xxxx'], ['AAAA', 'AAAA'], ['not base64', 'not base64!!'], ['one block short', ONE.slice(0, -4)], ['a block more', `${ONE}AAAA`],
    ['a leading blank', ` ${ONE}`], ['a trailing newline', `${ONE}\n`], ['trailing newlines and a blank', `${ONE}\n\n `], ['a blank inside', `${ONE.slice(0, 100)} ${ONE.slice(100)}`],
    ['a newline inside', `${ONE.slice(0, 100)}\n${ONE.slice(100)}`], ['no padding', ONE.replace(/=+$/, '')], ['a leading tab', `\t${ONE}`], ['a trailing dash', `${ONE}-`],
    ['a carriage return and a newline at the end', `${ONE}\r\n`], ['a truncated structure', ONE.slice(0, 100)], ['a trailing blank only', ' '], ['an equals sign inside', ONE.replace('A', '=')]
  ]
  it.each(grid)('%s', (_label, text) => {
    expect(allCalls(shim, text)).toBe(allCalls(real, text))
  })

  it('reads text after the structure as Node does', () => {
    const base = Buffer.from(ONE, 'base64')
    const text = Buffer.concat([base, Buffer.from('trailing bytes')]).toString('base64')
    expect(allCalls(shim, text)).toBe(allCalls(real, text))
  })
})

describe('Certificate takes the arguments Node takes', () => {
  const bytes = Buffer.from(ONE)
  const arguments_: Array<[string, unknown, unknown?]> = [
    ['an empty string', ''], ['an empty buffer', Buffer.alloc(0)], ['an empty Uint8Array', new Uint8Array(0)], ['an empty ArrayBuffer', new ArrayBuffer(0)], ['four zero bytes', new Uint8Array(4)],
    ['an ArrayBuffer', new Uint8Array(bytes).buffer], ['a DataView', new DataView(new Uint8Array(bytes).buffer)], ['a Uint8Array', new Uint8Array(bytes)], ['a Uint16Array', new Uint16Array(3)], ['a Float64Array', new Float64Array(3)],
    ['a SharedArrayBuffer', new SharedArrayBuffer(4)],
    ['hex text', bytes.toString('hex'), 'hex'], ['base64 text read as base64', bytes.toString('base64'), 'base64'], ['UCS-2 text', Buffer.from(ONE, 'utf16le').toString('utf16le'), 'utf16le'],
    ['UCS-2 bytes read as Latin-1', Buffer.from(ONE, 'utf16le').toString('latin1'), 'utf16le'], ['the encoding buffer', ONE, 'buffer'], ['the encoding BUFFER', ONE, 'BUFFER'], ['the encoding UTF8', ONE, 'UTF8'],
    ['an encoding of undefined', ONE, undefined], ['an encoding of null', ONE, null], ['an encoding of an object', ONE, {}], ['an empty encoding', ONE, ''], ['an unknown encoding', ONE, 'nope'], ['an encoding that is a number', ONE, 1],
    ['an encoding that is a symbol', ONE, Symbol('x')], ['an encoding that is true', ONE, true], ['an unknown encoding with a buffer', bytes, 'nope'], ['latin1', ONE, 'latin1'], ['ucs2', ONE, 'ucs2'],
    ['nothing', undefined], ['null', null], ['a number', 1], ['an object', {}], ['an array', []], ['true', true], ['a symbol', Symbol('x')], ['a bigint', 1n], ['a function', () => 1]
  ]
  it.each(arguments_)('%s', (_label, spkacArgument, encoding) => {
    expect(allCalls(shim, spkacArgument, encoding)).toBe(allCalls(real, spkacArgument, encoding))
  })

  it('with no argument at all', () => {
    for (const member of MEMBERS) expect(outcome(() => shim[member]())).toBe(outcome(() => real[member]()))
  })
})

describe('Certificate as a function and a class', () => {
  it('is called with or without new, and each gives an instance whose members are the prototype\'s', () => {
    for (const api of [shim, real]) {
      expect(api() instanceof api).toBe(true)
      expect(new api() instanceof api).toBe(true)
      expect(Object.getOwnPropertyNames(api())).toEqual([])
      for (const member of MEMBERS) expect(api.prototype[member]).toBeTypeOf('function')
    }
    expect(Object.getPrototypeOf(shim())).toBe(shim.prototype)
  })

  it.each(MEMBERS)('has %s as the same function on the class as on the instance, as Node does', (member) => {
    expect(shim.prototype[member] === shim[member]).toBe(real.prototype[member] === real[member])
  })

  it('has the name, length and property attributes of Node\'s', () => {
    const describeIt = (api: CertificateApi): unknown => ({
      name: api.name, length: api.length,
      statics: Object.fromEntries(MEMBERS.map((member) => [member, { name: api[member].name, length: api[member].length, ...describeProperty(Object.getOwnPropertyDescriptor(api, member)) }])),
      prototype: Object.fromEntries(MEMBERS.map((member) => [member, { name: api.prototype[member]!.name, length: api.prototype[member]!.length, ...describeProperty(Object.getOwnPropertyDescriptor(api.prototype, member)) }])),
      keys: Object.keys(api), prototypeKeys: Object.keys(api.prototype), toString: Object.prototype.toString.call(api()), constructorIsClass: api.prototype.constructor === api
    })
    expect(describeIt(shim)).toEqual(describeIt(real))
  })
})

function describeProperty (descriptor: PropertyDescriptor | undefined): object {
  return { writable: descriptor?.writable, enumerable: descriptor?.enumerable, configurable: descriptor?.configurable }
}

// ---------------------------------------------------------------------------------------------------- what the page refuses by name

describe('Certificate refuses by name what it cannot compute', () => {
  const sha3 = spkac({ spki: SPKI_RSA, signatureOid: '2.16.840.1.101.3.4.3.14', sign: signer('sha3-256', rsa) })
  const ed448 = nodeCrypto.generateKeyPairSync('ed448')
  const x448 = nodeCrypto.generateKeyPairSync('x448')
  const dsa = nodeCrypto.generateKeyPairSync('dsa', { modulusLength: 1024, divisorLength: 160 })
  const p224 = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'secp224r1' })

  it('a SHA-3 signature, which Node verifies, is refused when verified', () => {
    const text = sha3
    expect(real.verifySpkac(text)).toBe(true)
    expect(outcome(() => shim.verifySpkac(text))).toMatch(/^throws OrivonShimError /)
    // The challenge and the key read without the signature.
    expect(outcome(() => shim.exportChallenge(text))).toBe(outcome(() => real.exportChallenge(text)))
    expect(outcome(() => shim.exportPublicKey(text))).toBe(outcome(() => real.exportPublicKey(text)))
  })

  it.each([
    ['Ed448', spkac({ spki: spkiOf(ed448), signatureOid: '1.3.101.113', parameters: 'none', sign: signer(null, ed448) })],
    ['X448', spkac({ spki: spkiOf(x448), signatureOid: SIGNATURE.ed25519, parameters: 'none', sign: () => Buffer.alloc(64) })]
  ])('a %s key is read, and the whole answer is Node\'s', (_label, text) => {
    for (const member of ['exportPublicKey', 'exportChallenge', 'verifySpkac'] as const) expect(outcome(() => shim[member](text)), member).toBe(outcome(() => real[member](text)))
  })

  it.each([
    ['DSA', spkac({ spki: spkiOf(dsa), signatureOid: '1.2.840.10040.4.3', parameters: 'none', sign: signer('sha1', dsa) })],
    ['P-224', spkac({ spki: spkiOf(p224), signatureOid: SIGNATURE.ecSha256, parameters: 'none', sign: () => Buffer.alloc(8) })]
  ])('a %s key is refused where the key is read, and its challenge is still read', (_label, text) => {
    expect(outcome(() => shim.exportPublicKey(text))).toMatch(/^throws OrivonShimError /)
    expect(outcome(() => shim.verifySpkac(text))).toMatch(/^throws OrivonShimError /)
    expect(outcome(() => shim.exportChallenge(text))).toBe(outcome(() => real.exportChallenge(text)))
  })
})
