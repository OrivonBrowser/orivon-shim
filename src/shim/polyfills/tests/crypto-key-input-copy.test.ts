// A key made from a buffer does not change when the buffer does, as Node's keys do not: `createPrivateKey` and
// `createPublicKey` copy the bytes they are given, whatever the form (DER, PEM, JWK, a certificate). The input is
// zeroed after the key is made, and the key's `export`, its signatures and its shared secrets must stay what they were.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'

/** The page's key functions, which take what Node's types leave out (a case may pass any buffer shape). */
interface Functions {
  createPublicKey: (key: unknown) => nodeCrypto.KeyObject
  createPrivateKey: (key: unknown) => nodeCrypto.KeyObject
  sign: (algorithm: string | null, data: Uint8Array, key: unknown) => Buffer
  verify: (algorithm: string | null, data: Uint8Array, key: unknown, signature: Uint8Array) => boolean
  diffieHellman: (options: { privateKey: nodeCrypto.KeyObject, publicKey: nodeCrypto.KeyObject }) => Buffer
}
const shim = page as unknown as Functions
const hex = (value: Uint8Array | string): string => typeof value === 'string' ? value : Buffer.from(value).toString('hex')
const message = Buffer.from('a message the key signs')
/** A Node key as the page's `KeyObject`, which is what the page's `diffieHellman` takes on both sides. */
const toPage = (key: nodeCrypto.KeyObject): nodeCrypto.KeyObject => key.type === 'private'
  ? shim.createPrivateKey(key.export({ format: 'pem', type: 'pkcs8' }))
  : shim.createPublicKey(key.export({ format: 'pem', type: 'spki' }))

const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBgjCCASmgAwIBAgIUWKbykFbJiFQWcpF5EpHACudnq8AwCgYIKoZIzj0EAwIw
FjEUMBIGA1UEAwwLb3Jpdm9uLXRlc3QwIBcNMjYxMjE5MTM1MjE3WhgPMjEyNjEx
MjUxMzUyMTdaMBYxFDASBgNVBAMMC29yaXZvbi10ZXN0MFkwEwYHKoZIzj0CAQYI
KoZIzj0DAQcDQgAEA+dXTJ1lDStmptGIEuYYh7ESyXl3QPeAhHyelQ581a3jv4LC
Q3WVk83gz8Vc2BUm3IxUqYFJlKTvzflmuIkmsaNTMFEwHQYDVR0OBBYEFBlQ6hNY
yxEsd96/brlYHeYDBjmtMB8GA1UdIwQYMBaAFBlQ6hNYyxEsd96/brlYHeYDBjmt
MA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgZfqMwHaFurXZL1Fc
RmGpjDd0H+p4AcoRDg3GtnZf0XcCIAfrgtdc7CwVO2ivLtnvMBoFz/NDSSOBpaaT
maIu7cxG
-----END CERTIFICATE-----`

const pairs = {
  ed25519: nodeCrypto.generateKeyPairSync('ed25519'),
  x25519: nodeCrypto.generateKeyPairSync('x25519'),
  ec: nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }),
  secp256k1: nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'secp256k1' }),
  rsa: nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
}

/** The same bytes in three kinds of holder: a Buffer, a view with an offset into a larger buffer, and an ArrayBuffer. */
const holders: ReadonlyArray<readonly [string, (bytes: Uint8Array) => { input: unknown, wipe: () => void }]> = [
  ['a Buffer', (bytes) => { const input = Buffer.from(bytes); return { input, wipe: () => input.fill(0) } }],
  ['a view into a larger buffer', (bytes) => {
    const larger = new Uint8Array(bytes.length + 16).fill(0xaa)
    larger.set(bytes, 8)
    return { input: larger.subarray(8, 8 + bytes.length), wipe: () => larger.fill(0) }
  }],
  ['an ArrayBuffer', (bytes) => { const input = new Uint8Array(bytes).buffer; return { input, wipe: () => new Uint8Array(input).fill(0) } }]
]

const privateForms: ReadonlyArray<readonly [string, keyof typeof pairs, 'pkcs8' | 'sec1' | 'pkcs1']> = [
  ['ed25519', 'ed25519', 'pkcs8'], ['x25519', 'x25519', 'pkcs8'], ['P-256', 'ec', 'pkcs8'], ['P-256 as SEC1', 'ec', 'sec1'],
  ['secp256k1', 'secp256k1', 'pkcs8'], ['RSA', 'rsa', 'pkcs8'], ['RSA as PKCS#1', 'rsa', 'pkcs1']
]

describe.each(holders)('a private key read from DER held in %s', (_holder, hold) => {
  it.each(privateForms)('%s: zeroing the input leaves export, signature and shared secret as they were', (_label, kind, type) => {
    const { privateKey, publicKey } = pairs[kind]
    const der = privateKey.export({ format: 'der', type }) as Buffer
    const { input, wipe } = hold(der)
    const key = shim.createPrivateKey({ key: input, format: 'der', type })
    const exported = (): string => hex(key.export({ format: 'der', type: 'pkcs8' }))
    const before = exported()
    const beforeJwk = JSON.stringify(key.export({ format: 'jwk' }))
    expect(before).toBe(hex(privateKey.export({ format: 'der', type: 'pkcs8' })))
    wipe()

    expect(exported()).toBe(before)
    expect(JSON.stringify(key.export({ format: 'jwk' }))).toBe(beforeJwk)
    if (kind === 'x25519') {
      expect(hex(shim.diffieHellman({ privateKey: key, publicKey: toPage(publicKey) }))).toBe(hex(nodeCrypto.diffieHellman({ privateKey, publicKey })))
    } else if (kind === 'ed25519') {
      const signature = shim.sign(null, message, key)
      expect(nodeCrypto.verify(null, message, publicKey, signature)).toBe(true)
      expect(hex(signature)).toBe(hex(nodeCrypto.sign(null, message, privateKey)))
    } else if (kind === 'rsa') {
      const signature = shim.sign('sha256', message, key)
      expect(hex(signature)).toBe(hex(nodeCrypto.sign('sha256', message, privateKey)))
    } else {
      const signature = shim.sign('sha256', message, key)
      expect(nodeCrypto.verify('sha256', message, publicKey, signature)).toBe(true)
      const peer = nodeCrypto.generateKeyPairSync('ec', { namedCurve: kind === 'ec' ? 'P-256' : 'secp256k1' })
      expect(hex(shim.diffieHellman({ privateKey: key, publicKey: toPage(peer.publicKey) }))).toBe(hex(nodeCrypto.diffieHellman({ privateKey, publicKey: peer.publicKey })))
    }
  })
})

const publicForms: ReadonlyArray<readonly [string, keyof typeof pairs, 'spki' | 'pkcs1']> = [
  ['ed25519', 'ed25519', 'spki'], ['x25519', 'x25519', 'spki'], ['P-256', 'ec', 'spki'], ['secp256k1', 'secp256k1', 'spki'],
  ['RSA', 'rsa', 'spki'], ['RSA as PKCS#1', 'rsa', 'pkcs1']
]

describe.each(holders)('a public key read from DER held in %s', (_holder, hold) => {
  it.each(publicForms)('%s: zeroing the input leaves export, verification and shared secret as they were', (_label, kind, type) => {
    const { privateKey, publicKey } = pairs[kind]
    const { input, wipe } = hold(publicKey.export({ format: 'der', type }) as Buffer)
    const key = shim.createPublicKey({ key: input, format: 'der', type })
    const before = hex(key.export({ format: 'der', type: 'spki' }))
    expect(before).toBe(hex(publicKey.export({ format: 'der', type: 'spki' })))
    wipe()

    expect(hex(key.export({ format: 'der', type: 'spki' }))).toBe(before)
    expect(JSON.stringify(key.export({ format: 'jwk' }))).toBe(JSON.stringify(publicKey.export({ format: 'jwk' })))
    if (kind === 'x25519') {
      expect(hex(shim.diffieHellman({ privateKey: toPage(privateKey), publicKey: key }))).toBe(hex(nodeCrypto.diffieHellman({ privateKey, publicKey })))
    } else {
      const algorithm = kind === 'ed25519' ? null : 'sha256'
      expect(shim.verify(algorithm, message, key, nodeCrypto.sign(algorithm, message, privateKey))).toBe(true)
    }
  })
})

describe('a key made from a public key or a private one does not follow the key it came from', () => {
  it('createPublicKey of a private KeyObject keeps its own copy of the public half', () => {
    const { input, wipe } = holders[0]![1](pairs.ed25519.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer)
    const priv = shim.createPrivateKey({ key: input, format: 'der', type: 'pkcs8' })
    const pub = shim.createPublicKey(priv)
    const before = hex(pub.export({ format: 'der', type: 'spki' }))
    wipe()
    expect(hex(pub.export({ format: 'der', type: 'spki' }))).toBe(before)
    expect(before).toBe(hex(pairs.ed25519.publicKey.export({ format: 'der', type: 'spki' })))
  })
})

describe('a key read from PEM or JWK does not follow the input either', () => {
  it('a PEM held in a Buffer', () => {
    const text = Buffer.from(pairs.ed25519.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string)
    const key = shim.createPrivateKey(text)
    const before = hex(key.export({ format: 'der', type: 'pkcs8' }))
    text.fill(0)
    expect(hex(key.export({ format: 'der', type: 'pkcs8' }))).toBe(before)
    expect(before).toBe(hex(pairs.ed25519.privateKey.export({ format: 'der', type: 'pkcs8' })))
  })

  it.each(['ed25519', 'x25519', 'ec', 'rsa'] as const)('a JWK of %s whose members are replaced after the key is made', (kind) => {
    const jwk = pairs[kind].privateKey.export({ format: 'jwk' }) as Record<string, string>
    const key = shim.createPrivateKey({ key: { ...jwk }, format: 'jwk' })
    const before = hex(key.export({ format: 'der', type: 'pkcs8' }))
    for (const member of Object.keys(jwk)) if (!['kty', 'crv'].includes(member)) jwk[member] = 'AAAA'
    expect(hex(key.export({ format: 'der', type: 'pkcs8' }))).toBe(before)
  })

  it('a certificate in PEM held in a Buffer', () => {
    const text = Buffer.from(CERTIFICATE)
    const key = shim.createPublicKey(text)
    const before = hex(key.export({ format: 'der', type: 'spki' }))
    text.fill(0)
    expect(hex(key.export({ format: 'der', type: 'spki' }))).toBe(before)
    expect(before).toBe(hex(nodeCrypto.createPublicKey(CERTIFICATE).export({ format: 'der', type: 'spki' })))
  })

  // The page's DER reader also takes a certificate where a PKCS#8 is declared (Node refuses it); the key it takes out of
  // the certificate is held to the same rule.
  it('a certificate in DER, which the page reads where Node does not', () => {
    const der = Buffer.from(CERTIFICATE.split('\n').slice(1, -1).join(''), 'base64')
    const key = shim.createPublicKey({ key: der, format: 'der', type: 'pkcs8' })
    const before = hex(key.export({ format: 'der', type: 'spki' }))
    der.fill(0)
    expect(hex(key.export({ format: 'der', type: 'spki' }))).toBe(before)
    expect(before).toBe(hex(nodeCrypto.createPublicKey(CERTIFICATE).export({ format: 'der', type: 'spki' })))
  })
})
