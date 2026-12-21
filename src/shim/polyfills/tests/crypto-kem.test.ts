// `crypto.encapsulate` and `crypto.decapsulate` of the page, held to Node's own crypto. A key encapsulated by either side is
// decapsulated by the other (RSA's RSASVE and RFC 9180's DHKEM over P-256, P-384, P-521 and X25519); a ciphertext Node
// accepts or rejects, the page accepts or rejects, with the same shared key; each call that fails, fails with Node's class,
// code and message, thrown at the call or handed to the callback where Node does it there. A key type the page cannot
// hold (X448, ML-KEM, ...) is refused by name where the key is read.

import * as nodeCrypto from 'node:crypto'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'

interface Encapsulated { sharedKey: Buffer, ciphertext: Buffer }
/** The members of `crypto` these tests call, loosely typed: a case may pass anything. */
interface Api {
  encapsulate: (key?: unknown, callback?: unknown) => Encapsulated | undefined
  decapsulate: (key?: unknown, ciphertext?: unknown, callback?: unknown) => Buffer | undefined
  createPublicKey: (key?: unknown) => nodeCrypto.KeyObject
  createPrivateKey: (key?: unknown) => nodeCrypto.KeyObject
  createSecretKey: (key?: unknown) => nodeCrypto.KeyObject
}
const shim = page as unknown as Api
const real = nodeCrypto as unknown as Api
const hex = (value: Uint8Array): string => Buffer.from(value).toString('hex')

/** What a value comes to in a comparison: bytes by their hex, a result object field by field. */
function shown (value: unknown, secret: boolean): unknown {
  if (value instanceof Uint8Array) return secret ? `${value.length} bytes` : hex(value)
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, shown(field, secret)]))
  return value
}

/** What a call gives, or the class, code and message of what it throws, in one comparable text. `secret` hides random bytes behind their length. */
function outcome (call: () => unknown, secret = false): string {
  try {
    return `returns ${JSON.stringify(shown(call(), secret))}`
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    return `throws ${(error as Error).constructor.name} ${String(code)} ${message}`
  }
}

/** What the call returns and what the callback is given once it has run, as one text. */
async function callbackOutcome (call: (callback: (...args: unknown[]) => void) => unknown, secret = false): Promise<string> {
  return await new Promise<string>((resolve) => {
    let returned: string
    try {
      returned = JSON.stringify(call((error: unknown, result: unknown) => {
        const failure = error as { code?: string, message: string, library?: string, opensslErrorStack?: string[] } | null
        const told = failure === null ? `ok ${JSON.stringify(shown(result, secret))}` : `error ${failure.code === undefined ? 'no code' : failure.code} ${failure.message} ${String(failure.library)} ${JSON.stringify(failure.opensslErrorStack ?? [])}`
        resolve(`${returned} then ${told}`)
      }))
    } catch (error) {
      resolve(`throws ${(error as Error).constructor.name} ${String((error as { code?: string }).code)} ${(error as Error).message}`)
    }
  })
}

// ---------------------------------------------------------------------------------------------------- the keys

const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
const rsa512 = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 512 })
const rsa2048 = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const rsa1025 = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1025 })
const rsaE3 = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024, publicExponent: 3 })
const pss = nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength: 1024 })
const ec = Object.fromEntries(['P-256', 'P-384', 'P-521', 'secp256k1'].map((namedCurve) => [namedCurve, nodeCrypto.generateKeyPairSync('ec', { namedCurve })]))
const ed = nodeCrypto.generateKeyPairSync('ed25519')
const x = nodeCrypto.generateKeyPairSync('x25519')
const x2 = nodeCrypto.generateKeyPairSync('x25519')

const pemOf = (key: nodeCrypto.KeyObject): string => key.export({ format: 'pem', type: key.type === 'private' ? 'pkcs8' : 'spki' }) as string
const pairOf = (pair: nodeCrypto.KeyPairKeyObjectResult): [string, string] => [pemOf(pair.privateKey), pemOf(pair.publicKey)]

/** The keys as PEM, so that each side reads its own KeyObject from the same text. */
const pems = {
  rsa: pairOf(rsa), rsa512: pairOf(rsa512), rsa2048: pairOf(rsa2048), rsa1025: pairOf(rsa1025), rsaE3: pairOf(rsaE3), pss: pairOf(pss),
  p256: pairOf(ec['P-256']!), p384: pairOf(ec['P-384']!), p521: pairOf(ec['P-521']!), k1: pairOf(ec.secp256k1!),
  ed: pairOf(ed), x: pairOf(x), x2: pairOf(x2)
} satisfies Record<string, [string, string]>
type Name = keyof typeof pems

const priv = (c: Api, name: Name): nodeCrypto.KeyObject => c.createPrivateKey(pems[name][0])
const pub = (c: Api, name: Name): nodeCrypto.KeyObject => c.createPublicKey(pems[name][1])

/** The keys a KEM works for, and the sizes Node gives their shared key and ciphertext. */
const WORKING: ReadonlyArray<readonly [Name, number, number]> = [
  ['rsa', 128, 128], ['rsa512', 64, 64], ['rsa2048', 256, 256], ['rsa1025', 129, 129], ['rsaE3', 128, 128],
  ['p256', 32, 65], ['p384', 48, 97], ['p521', 64, 133], ['x', 32, 32]
]
/** The keys the page holds and OpenSSL has no KEM for. */
const FAILING: readonly Name[] = ['pss', 'k1', 'ed']

/** Each case runs against Node and against the page; both must give the same outcome. */
function sameAsNode (cases: ReadonlyArray<readonly [string, (c: Api) => unknown]>, secret = false): void {
  it.each(cases.map(([label, call]) => [label, call] as const))('%s', (_label, call) => {
    expect(outcome(() => call(shim), secret)).toBe(outcome(() => call(real), secret))
  })
}

// ---------------------------------------------------------------------------------------------------- across the two sides

describe('encapsulate and decapsulate across Node and the page', () => {
  it.each(WORKING)('%s: each side decapsulates what the other encapsulates, with Node\'s sizes', (name, sharedSize, ciphertextSize) => {
    const mine = shim.encapsulate(pub(shim, name))!
    const theirs = real.encapsulate(pub(real, name))!
    for (const result of [mine, theirs]) {
      // The page's Buffer is the package's, so a Buffer of either side is told by what it is called.
      expect([result.sharedKey.constructor.name, result.ciphertext.constructor.name]).toEqual(['Buffer', 'Buffer'])
      expect([result.sharedKey.length, result.ciphertext.length]).toEqual([sharedSize, ciphertextSize])
    }
    expect(Object.keys(mine)).toEqual(['sharedKey', 'ciphertext'])
    expect(hex(real.decapsulate(priv(real, name), mine.ciphertext)!)).toBe(hex(mine.sharedKey))
    expect(hex(shim.decapsulate(priv(shim, name), theirs.ciphertext)!)).toBe(hex(theirs.sharedKey))
    expect(hex(shim.decapsulate(priv(shim, name), mine.ciphertext)!)).toBe(hex(mine.sharedKey))
  })

  it.each(WORKING)('%s: two encapsulations of one key differ', (name) => {
    const [first, second] = [shim.encapsulate(pub(shim, name))!, shim.encapsulate(pub(shim, name))!]
    expect(hex(first.ciphertext)).not.toBe(hex(second.ciphertext))
    expect(hex(first.sharedKey)).not.toBe(hex(second.sharedKey))
  })

  it.each(WORKING)('%s: a private key encapsulates as its public half does', (name) => {
    const result = shim.encapsulate(priv(shim, name))!
    expect(hex(real.decapsulate(priv(real, name), result.ciphertext)!)).toBe(hex(result.sharedKey))
    const theirs = real.encapsulate(priv(real, name))!
    expect(hex(shim.decapsulate(priv(shim, name), theirs.ciphertext)!)).toBe(hex(theirs.sharedKey))
  })

  it('takes the key as a PEM, a buffer, a DER and a JWK, as Node does', () => {
    const publicDer = rsa.publicKey.export({ format: 'der', type: 'spki' })
    const privateDer = rsa.privateKey.export({ format: 'der', type: 'pkcs8' })
    const forEncapsulation = [pems.rsa[1], pems.rsa[0], Buffer.from(pems.rsa[1]), { key: publicDer, format: 'der', type: 'spki' }, { key: rsa.publicKey.export({ format: 'der', type: 'pkcs1' }), format: 'der', type: 'pkcs1' },
      { key: rsa.publicKey.export({ format: 'jwk' }), format: 'jwk' }, { key: rsa.privateKey.export({ format: 'jwk' }), format: 'jwk' }, { key: pub(shim, 'rsa') }, { key: priv(shim, 'rsa') }, { key: privateDer, format: 'der', type: 'pkcs8' }]
    for (const key of forEncapsulation) {
      const result = shim.encapsulate(key)!
      expect(hex(real.decapsulate(rsa.privateKey, result.ciphertext)!)).toBe(hex(result.sharedKey))
    }
    const forDecapsulation = [pems.rsa[0], Buffer.from(pems.rsa[0]), { key: privateDer, format: 'der', type: 'pkcs8' }, { key: rsa.privateKey.export({ format: 'jwk' }), format: 'jwk' }, { key: priv(shim, 'rsa') }]
    const sent = real.encapsulate(rsa.publicKey)!
    for (const key of forDecapsulation) expect(hex(shim.decapsulate(key, sent.ciphertext)!)).toBe(hex(sent.sharedKey))
  })

  it('takes the ciphertext as a string, an ArrayBuffer and any view', () => {
    const sent = real.encapsulate(ec['P-256']!.publicKey)!
    const bytes = new Uint8Array(sent.ciphertext)
    for (const ciphertext of [bytes, bytes.buffer, new DataView(bytes.buffer), Buffer.from(sent.ciphertext)]) {
      expect(hex(shim.decapsulate(priv(shim, 'p256'), ciphertext)!)).toBe(hex(sent.sharedKey))
    }
  })

  it.each(['compressed', 'hybrid', 'uncompressed'] as const)('reads a key whose public point is %s as Node does, with the same context', (form) => {
    const sent = real.encapsulate(nodeCrypto.createPrivateKey(SEC1[form]))!
    expect(hex(shim.decapsulate(SEC1[form], sent.ciphertext)!)).toBe(hex(sent.sharedKey))
    const made = shim.encapsulate(shim.createPublicKey(SEC1[form]))!
    expect(hex(real.decapsulate(SEC1.uncompressed, made.ciphertext)!)).toBe(hex(made.sharedKey))
  })
})

/** One P-256 private key as OpenSSL writes it with the public point in each form `-conv_form` gives. */
const SEC1 = {
  uncompressed: '-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEID7aSA+zj/6FZkhrg5+ehDEuASWcLjquxIJLx49No9X0oAoGCCqGSM49\nAwEHoUQDQgAEZnZFyXchQUh+YUCkVv7gKkAlGtqCfxGy858f02Sl6DVbByQ5wXxN\nVu+4F1cMxdpa7xCDnF1eP4wxdp1NATh76A==\n-----END EC PRIVATE KEY-----\n',
  compressed: '-----BEGIN EC PRIVATE KEY-----\nMFcCAQEEID7aSA+zj/6FZkhrg5+ehDEuASWcLjquxIJLx49No9X0oAoGCCqGSM49\nAwEHoSQDIgACZnZFyXchQUh+YUCkVv7gKkAlGtqCfxGy858f02Sl6DU=\n-----END EC PRIVATE KEY-----\n',
  hybrid: '-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEID7aSA+zj/6FZkhrg5+ehDEuASWcLjquxIJLx49No9X0oAoGCCqGSM49\nAwEHoUQDQgAGZnZFyXchQUh+YUCkVv7gKkAlGtqCfxGy858f02Sl6DVbByQ5wXxN\nVu+4F1cMxdpa7xCDnF1eP4wxdp1NATh76A==\n-----END EC PRIVATE KEY-----\n'
}

// ---------------------------------------------------------------------------------------------------- what Node accepts and refuses

/** A ciphertext Node made for each working key, which the cases below change. */
const sentCiphertext: Partial<Record<Name, Buffer>> = {}
for (const [name] of WORKING) sentCiphertext[name] = real.encapsulate(pub(real, name))!.ciphertext

describe('decapsulate takes the ciphertexts Node takes', () => {
  const decapsulating = (name: Name, ciphertext: (bytes: Buffer) => Buffer): [string, (c: Api) => unknown] => [`${name}`, (c) => c.decapsulate(priv(c, name), ciphertext(Buffer.from(sentCiphertext[name]!)))]
  describe('RSA', () => {
    const size = 128
    const value = (last: number): Buffer => { const bytes = Buffer.alloc(size); bytes[size - 1] = last; return bytes }
    sameAsNode([
      ['the ciphertext it made', (c) => c.decapsulate(priv(c, 'rsa'), sentCiphertext.rsa)],
      ['a ciphertext one byte short', (c) => c.decapsulate(priv(c, 'rsa'), sentCiphertext.rsa!.subarray(1))],
      ['a ciphertext one byte long', (c) => c.decapsulate(priv(c, 'rsa'), Buffer.concat([sentCiphertext.rsa!, Buffer.alloc(1)]))],
      ['an empty ciphertext', (c) => c.decapsulate(priv(c, 'rsa'), Buffer.alloc(0))],
      ['zero', (c) => c.decapsulate(priv(c, 'rsa'), value(0))],
      ['one', (c) => c.decapsulate(priv(c, 'rsa'), value(1))],
      ['two', (c) => c.decapsulate(priv(c, 'rsa'), value(2))],
      ['bytes of 0xff, which are above the modulus', (c) => c.decapsulate(priv(c, 'rsa'), Buffer.alloc(size, 255))],
      ['a value of the modulus itself', (c) => c.decapsulate(priv(c, 'rsa'), Buffer.from(rsa.privateKey.export({ format: 'jwk' }).n!, 'base64url'))],
      ['a value one below the modulus', (c) => { const n = Buffer.from(rsa.privateKey.export({ format: 'jwk' }).n!, 'base64url'); n[size - 1]! -= 1; return c.decapsulate(priv(c, 'rsa'), n) }],
      ['bytes any value below the modulus has', (c) => c.decapsulate(priv(c, 'rsa'), Buffer.alloc(size, 7))],
      ['a string, as UTF-8 bytes', (c) => c.decapsulate(priv(c, 'rsa'), 'hello')],
      ['an RSA-PSS key', (c) => c.decapsulate(priv(c, 'pss'), Buffer.alloc(size, 7))]
    ])
  })

  describe('EC and X25519', () => {
    const hybrid = (bytes: Buffer): Buffer => { bytes[0] = 6 + (bytes[bytes.length - 1]! & 1); return bytes }
    sameAsNode([
      ...(['p256', 'p384', 'p521', 'x'] as const).map((name) => decapsulating(name, (bytes) => bytes)),
      ...(['p256', 'p384', 'p521'] as const).flatMap((name) => [
        decapsulating(name, (bytes) => bytes.subarray(1)),
        decapsulating(name, (bytes) => Buffer.concat([bytes, Buffer.alloc(1)])),
        decapsulating(name, () => Buffer.alloc(0)),
        decapsulating(name, (bytes) => { bytes[10] = bytes[10]! ^ 1; return bytes }),
        decapsulating(name, (bytes) => { bytes[0] = 2; return bytes.subarray(0, 1 + (bytes.length - 1) / 2) }),
        decapsulating(name, (bytes) => Buffer.alloc(bytes.length)),
        decapsulating(name, (bytes) => Buffer.alloc(1)),
        decapsulating(name, hybrid),
        decapsulating(name, (bytes) => { bytes[0] = 6 + 1 - (bytes[bytes.length - 1]! & 1); return bytes }),
        decapsulating(name, (bytes) => { bytes[0] = 5; return bytes })
      ]),
      ['a ciphertext of another curve', (c) => c.decapsulate(priv(c, 'p384'), sentCiphertext.p256)],
      ['a ciphertext of the public key of the private key itself', (c) => c.decapsulate(priv(c, 'p256'), Buffer.from(c.createPublicKey(pems.p256[1]).export({ format: 'der', type: 'spki' }).subarray(-65)))],
      ['an X25519 ciphertext one byte short', (c) => c.decapsulate(priv(c, 'x'), Buffer.alloc(31, 3))],
      ['an X25519 ciphertext one byte long', (c) => c.decapsulate(priv(c, 'x'), Buffer.alloc(33, 3))],
      ['an X25519 ciphertext of zeros, a point of small order', (c) => c.decapsulate(priv(c, 'x'), Buffer.alloc(32))],
      ['an X25519 ciphertext of 0xff bytes', (c) => c.decapsulate(priv(c, 'x'), Buffer.alloc(32, 255))],
      ['an X25519 ciphertext with the top bit set', (c) => c.decapsulate(priv(c, 'x'), Buffer.concat([sentCiphertext.x!.subarray(0, 31), Buffer.from([sentCiphertext.x![31]! | 0x80])]))],
      ['an X25519 ciphertext of the point 1', (c) => { const bytes = Buffer.alloc(32); bytes[0] = 1; return c.decapsulate(priv(c, 'x'), bytes) }],
      ['an X25519 ciphertext of the point 8', (c) => { const bytes = Buffer.alloc(32); bytes[0] = 8; return c.decapsulate(priv(c, 'x'), bytes) }],
      ['an X25519 ciphertext of the prime', (c) => c.decapsulate(priv(c, 'x'), Buffer.from('edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', 'hex'))],
      ['an X25519 ciphertext of another key', (c) => c.decapsulate(priv(c, 'x2'), sentCiphertext.x)]
    ])
  })

  describe('keys with no KEM', () => {
    sameAsNode([
      ...FAILING.map((name): [string, (c: Api) => unknown] => [`decapsulate with ${name}`, (c) => c.decapsulate(priv(c, name), Buffer.alloc(32, 7))]),
      ...FAILING.map((name): [string, (c: Api) => unknown] => [`encapsulate with ${name}`, (c) => c.encapsulate(pub(c, name))])
    ])
  })
})

// ---------------------------------------------------------------------------------------------------- arguments

describe('arguments and errors', () => {
  const bad = [undefined, null, 1, true, {}, [], '', 'garbage', Buffer.alloc(0), Buffer.from('not a key'), () => 1, Symbol.iterator, 10n]
  sameAsNode([
    ...bad.map((key, at): [string, (c: Api) => unknown] => [`encapsulate key ${at}`, (c) => c.encapsulate(key)]),
    ...bad.map((key, at): [string, (c: Api) => unknown] => [`decapsulate key ${at}`, (c) => c.decapsulate(key, Buffer.alloc(1))]),
    ['encapsulate with an object with no key', (c) => c.encapsulate({ format: 'pem' })],
    ['encapsulate with a number as the key of an object', (c) => c.encapsulate({ key: 5 })],
    ['encapsulate with a JWK that is not marked', (c) => c.encapsulate({ key: rsa.publicKey.export({ format: 'jwk' }) })],
    ['encapsulate with a secret key', (c) => c.encapsulate(c.createSecretKey(Buffer.alloc(16)))],
    ['decapsulate with a secret key', (c) => c.decapsulate(c.createSecretKey(Buffer.alloc(16)), Buffer.alloc(16))],
    ['decapsulate with a public key', (c) => c.decapsulate(pub(c, 'rsa'), sentCiphertext.rsa)],
    ['decapsulate with a public PEM', (c) => c.decapsulate(pems.rsa[1], sentCiphertext.rsa)],
    ['decapsulate with a public KeyObject in an object', (c) => c.decapsulate({ key: pub(c, 'rsa') }, sentCiphertext.rsa)],
    ['decapsulate with a PEM that holds no key', (c) => c.decapsulate('-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n', Buffer.alloc(1))],
    ['encapsulate with a callback that is no function', (c) => c.encapsulate(pub(c, 'rsa'), 1)],
    ['encapsulate with a callback that is null', (c) => c.encapsulate(pub(c, 'rsa'), null)],
    ['decapsulate with a callback that is no function', (c) => c.decapsulate(priv(c, 'rsa'), sentCiphertext.rsa, 'x')],
    ['the callback is checked before the key', (c) => c.decapsulate(1, 2, 3)],
    ['the key is checked before the ciphertext', (c) => c.decapsulate(1, 2)],
    ['the key object is checked before the ciphertext', (c) => c.decapsulate(pub(c, 'rsa'), 2)],
    ['the ciphertext is checked before the PEM is read', (c) => c.decapsulate('garbage', 2)],
    ...[undefined, null, 5, {}, [], true].map((ciphertext, at): [string, (c: Api) => unknown] => [`decapsulate ciphertext ${at}`, (c) => c.decapsulate(priv(c, 'rsa'), ciphertext)])
  ], true)

  it('have the arity and the names Node\'s functions have', () => {
    expect([shim.encapsulate.length, shim.decapsulate.length, shim.encapsulate.name, shim.decapsulate.name]).toEqual([real.encapsulate.length, real.decapsulate.length, real.encapsulate.name, real.decapsulate.name])
  })

  it('refuses a CryptoKey by name', async () => {
    const cryptoKey = await nodeCrypto.webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
    for (const call of [() => shim.encapsulate(cryptoKey.publicKey), () => shim.decapsulate(cryptoKey.privateKey, Buffer.alloc(1)), () => shim.encapsulate({ key: cryptoKey.publicKey })]) {
      expect(outcome(call)).toMatch(/OrivonShimError|CryptoKey/)
    }
  })
})

// ---------------------------------------------------------------------------------------------------- callbacks

describe('callbacks', () => {
  const cases: ReadonlyArray<readonly [string, (c: Api, callback: (...args: unknown[]) => void) => unknown]> = [
    ['encapsulate RSA', (c, cb) => c.encapsulate(pub(c, 'rsa'), cb)],
    ['encapsulate EC', (c, cb) => c.encapsulate(pub(c, 'p384'), cb)],
    ['encapsulate X25519', (c, cb) => c.encapsulate(pub(c, 'x'), cb)],
    ['encapsulate Ed25519', (c, cb) => c.encapsulate(pub(c, 'ed'), cb)],
    ['encapsulate secp256k1', (c, cb) => c.encapsulate(pub(c, 'k1'), cb)],
    ['encapsulate a secret key', (c, cb) => c.encapsulate(c.createSecretKey(Buffer.alloc(3)), cb)],
    ['encapsulate a PEM that is no key', (c, cb) => c.encapsulate('garbage', cb)],
    ['decapsulate', (c, cb) => c.decapsulate(priv(c, 'rsa'), sentCiphertext.rsa, cb)],
    ['decapsulate a short ciphertext', (c, cb) => c.decapsulate(priv(c, 'rsa'), sentCiphertext.rsa!.subarray(2), cb)],
    ['decapsulate with a ciphertext that is no data', (c, cb) => c.decapsulate(priv(c, 'rsa'), 5, cb)],
    ['decapsulate with a public key', (c, cb) => c.decapsulate(pub(c, 'rsa'), sentCiphertext.rsa, cb)],
    ['decapsulate Ed25519', (c, cb) => c.decapsulate(priv(c, 'ed'), Buffer.alloc(32), cb)],
    ['decapsulate a bad EC point', (c, cb) => c.decapsulate(priv(c, 'p256'), Buffer.alloc(65), cb)],
    ['decapsulate a small-order X25519 point', (c, cb) => c.decapsulate(priv(c, 'x'), Buffer.alloc(32), cb)]
  ]
  it.each(cases)('%s answers as Node does', async (_label, call) => {
    const mine = await callbackOutcome((callback) => call(shim, callback), true)
    const theirs = await callbackOutcome((callback) => call(real, callback), true)
    expect(mine).toBe(theirs)
  })

  it('give a result a later call of the callback\'s own side can use', async () => {
    const result = await new Promise<Encapsulated>((resolve, reject) => {
      shim.encapsulate(pub(shim, 'p256'), (error: unknown, made: unknown) => { error === null ? resolve(made as Encapsulated) : reject(error as Error) })
    })
    const key = await new Promise<Buffer>((resolve, reject) => {
      shim.decapsulate(priv(shim, 'p256'), result.ciphertext, (error: unknown, shared: unknown) => { error === null ? resolve(shared as Buffer) : reject(error as Error) })
    })
    expect(hex(key)).toBe(hex(result.sharedKey))
    expect(hex(real.decapsulate(priv(real, 'p256'), result.ciphertext)!)).toBe(hex(result.sharedKey))
  })

  it('run after the call has returned, never before', async () => {
    const order: string[] = []
    shim.encapsulate(pub(shim, 'x'), () => { order.push('callback') })
    order.push('returned')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).toEqual(['returned', 'callback'])
  })

  it('work through util.promisify as Node\'s do', async () => {
    const encapsulating = (c: Api): ((key: unknown) => Promise<Encapsulated>) => promisify(c.encapsulate as never) as unknown as (key: unknown) => Promise<Encapsulated>
    const decapsulating = (c: Api): ((key: unknown, ciphertext: unknown) => Promise<Buffer>) => promisify(c.decapsulate as never) as unknown as (key: unknown, ciphertext: unknown) => Promise<Buffer>
    const mine = await encapsulating(shim)(pub(shim, 'rsa'))
    const theirs = await encapsulating(real)(pub(real, 'rsa'))
    expect(Object.keys(mine)).toEqual(Object.keys(theirs))
    expect(hex(await decapsulating(shim)(priv(shim, 'rsa'), mine.ciphertext))).toBe(hex(mine.sharedKey))
    await expect(encapsulating(shim)(pub(shim, 'ed'))).rejects.toThrow('Deriving bits failed')
  })
})

// ---------------------------------------------------------------------------------------------------- keys the page cannot hold

describe('keys the page cannot hold', () => {
  const unheld: ReadonlyArray<readonly [string, string, nodeCrypto.KeyPairKeyObjectResult]> = [
    ['X448', 'x448', nodeCrypto.generateKeyPairSync('x448')],
    ['Ed448', 'ed448', nodeCrypto.generateKeyPairSync('ed448')],
    ['P-224', 'ec', nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'secp224r1' })]
  ]
  it.each(unheld)('%s is refused by name where the key is read', (_label, _type, pair) => {
    for (const call of [() => shim.encapsulate(pemOf(pair.publicKey)), () => shim.decapsulate(pemOf(pair.privateKey), Buffer.alloc(8))]) {
      expect(outcome(call)).toMatch(/^throws OrivonShimError /)
    }
  })
})

describe('a key type OpenSSL has a KEM for and the page cannot read', () => {
  it('ML-KEM fails where createPublicKey and createPrivateKey fail, before any KEM is tried', () => {
    const pair = nodeCrypto.generateKeyPairSync('ml-kem-768' as never) as unknown as nodeCrypto.KeyPairKeyObjectResult
    const [publicPem, privatePem] = [pemOf(pair.publicKey), pemOf(pair.privateKey)]
    expect(outcome(() => shim.encapsulate(publicPem))).toBe(outcome(() => shim.createPublicKey(publicPem)))
    expect(outcome(() => shim.decapsulate(privatePem, Buffer.alloc(8)))).toBe(outcome(() => shim.createPrivateKey(privatePem)))
    expect(outcome(() => shim.encapsulate(publicPem))).toMatch(/^throws Error ERR_OSSL_UNSUPPORTED /)
  })
})
