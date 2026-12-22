// `createSign`, `createVerify`, `Sign` and `Verify` of the page, held to Node's own: each case runs on both and must give
// the same value or the same class, code and message. RSA PKCS#1 v1.5 signatures are byte for byte Node's; PSS and ECDSA
// are randomised, so each side verifies what the other signs. Data arrives in odd pieces, through `update` and through
// the writable stream.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'

type Api = typeof nodeCrypto
const shim = page as unknown as Api
const pem = { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } } as const
const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048, ...pem })
const generate = nodeCrypto.generateKeyPairSync as unknown as (type: string, options: object) => { publicKey: string, privateKey: string }
const pss = generate('rsa-pss', { modulusLength: 2048, hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha256', saltLength: 32, ...pem })
const ec = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1', ...pem })
const ed = nodeCrypto.generateKeyPairSync('ed25519', pem)
const x = nodeCrypto.generateKeyPairSync('x25519', pem)
const { constants } = nodeCrypto
const data = Buffer.alloc(1000, 'orivon-')

function outcome (call: () => unknown): string {
  try {
    const value = call()
    return `returns ${value instanceof Uint8Array ? Buffer.from(value).toString('hex') : typeof value === 'object' && value !== null ? value.constructor.name : JSON.stringify(value)}`
  } catch (error) {
    const { code, message } = error as { code?: string, message: string }
    // OpenSSL's decoder message differs from one build of it to another; the code is what a program reads.
    return `throws ${(error as Error).constructor.name} ${String(code)} ${code?.startsWith('ERR_OSSL') === true ? '' : message}`
  }
}
const same = (run: (api: Api) => unknown): void => { expect(outcome(() => run(shim))).toBe(outcome(() => run(nodeCrypto))) }

function pieces (signer: nodeCrypto.Sign | nodeCrypto.Verify): void {
  for (let at = 0, size = 1; at < data.length; at += size, size = (size * 3) % 67 + 1) signer.update(data.subarray(at, at + size))
}
const signed = (api: Api, algorithm: string, key: unknown): Buffer => { const signer = api.createSign(algorithm); pieces(signer); return signer.sign(key as never) }
const checked = (api: Api, algorithm: string, key: unknown, signature: Buffer): boolean => { const verifier = api.createVerify(algorithm); pieces(verifier); return verifier.verify(key as never, signature) }

describe('every digest the one-shot calls take', () => {
  const names = nodeCrypto.getHashes().filter((name) => !name.startsWith('shake') && !name.startsWith('blake'))
  it.each(names)('%s signs Node\'s bytes and verifies them', (name) => {
    const nodes = signed(nodeCrypto, name, rsa.privateKey)
    expect(signed(shim, name, rsa.privateKey).toString('hex')).toBe(nodes.toString('hex'))
    expect(checked(shim, name, rsa.publicKey, nodes)).toBe(true)
  })

  it.each(['blake2b512', 'blake2s256'])('%s: an RSA key is refused as Node refuses it, an EC key signs', (name) => {
    same((api) => signed(api, name, rsa.privateKey))
    expect(checked(nodeCrypto, name, ec.publicKey, signed(shim, name, ec.privateKey))).toBe(true)
    expect(checked(shim, name, ec.publicKey, signed(nodeCrypto, name, ec.privateKey))).toBe(true)
  })
})

describe('PSS', () => {
  const padding = constants.RSA_PKCS1_PSS_PADDING
  it.each([0, 20, 32, constants.RSA_PSS_SALTLEN_DIGEST, constants.RSA_PSS_SALTLEN_MAX_SIGN, undefined])('saltLength %s, in both directions', (saltLength) => {
    const options = { padding, ...(saltLength === undefined ? {} : { saltLength }) }
    expect(checked(nodeCrypto, 'RSA-SHA256', { key: rsa.publicKey, ...options }, signed(shim, 'RSA-SHA256', { key: rsa.privateKey, ...options }))).toBe(true)
    expect(checked(shim, 'RSA-SHA256', { key: rsa.publicKey, ...options }, signed(nodeCrypto, 'RSA-SHA256', { key: rsa.privateKey, ...options }))).toBe(true)
  })

  it('verifies an RSA-PSS key with its own restrictions', () => {
    expect(checked(shim, 'sha256', pss.publicKey, signed(nodeCrypto, 'sha256', pss.privateKey))).toBe(true)
    expect(checked(nodeCrypto, 'sha256', pss.publicKey, signed(shim, 'sha256', pss.privateKey))).toBe(true)
    same((api) => signed(api, 'sha512', pss.privateKey))
  })
})

describe('the calls that fail, as Node\'s do', () => {
  const sign = (key: unknown) => (api: Api) => api.createSign('sha256').update('a').sign(key as never).length
  it.each([
    ['no key', undefined], ['a number', 5], ['not a PEM', 'nope'],
    ['an Ed25519 key', ed.privateKey], ['an X25519 key', x.privateKey], ['a padding that is no number', { key: rsa.privateKey, padding: 'x' }],
    ['a salt length that is no integer', { key: rsa.privateKey, saltLength: 1.5 }], ['an encoding that is none', { key: ec.privateKey, dsaEncoding: 'x' }],
    ['no padding', { key: rsa.privateKey, padding: constants.RSA_NO_PADDING }]
  ])('sign: %s', (_name, key) => { same(sign(key)) })

  it('sign: a public KeyObject', () => { same((api) => sign(api.createPublicKey(rsa.publicKey))(api)) })

  it.each([
    ['no algorithm', (api: Api) => api.createSign(undefined as never)],
    ['an algorithm that is a number', (api: Api) => api.createVerify(1 as never)],
    ['an algorithm that is no digest', (api: Api) => api.createSign('nope')],
    ['ed25519 named', (api: Api) => api.createVerify('ed25519')],
    ['no signature', (api: Api) => api.createVerify('sha256').verify(rsa.publicKey, undefined as never)],
    ['a signature that is a number', (api: Api) => api.createVerify('sha256').verify('nope', 5 as never)],
    ['no key to verify with', (api: Api) => api.createVerify('sha256').verify(undefined as never, Buffer.alloc(1))],
    ['an Ed25519 key to verify with', (api: Api) => api.createVerify('sha256').verify(ed.publicKey, Buffer.alloc(64))],
    ['an unknown signature encoding', (api: Api) => api.createVerify('sha256').verify(rsa.publicKey, 'ab', 'nope' as never)],
    ['an unknown output encoding', (api: Api) => api.createSign('sha256').sign(rsa.privateKey, 'nope' as never)],
    ['data that is a number', (api: Api) => api.createSign('sha256').update(5 as never)],
    ['data that is an ArrayBuffer', (api: Api) => api.createSign('sha256').update(new ArrayBuffer(2) as never)],
    ['odd hex', (api: Api) => api.createSign('sha256').update('abc', 'hex')]
  ] as const)('%s', (_name, run) => { same(run) })

  it.each([
    ['a key that cannot be read', 'nope'], ['an Ed25519 key', ed.privateKey], ['a public key in PEM', rsa.publicKey],
    ['a bad option', { key: rsa.privateKey, padding: 'x' }], ['a salt too long for the key', { key: rsa.privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 1000 }],
    ['no padding', { key: rsa.privateKey, padding: constants.RSA_NO_PADDING }]
  ])('is spent or not by a failure as Node\'s is: %s', (_name, bad) => {
    same((api) => {
      const signer = api.createSign('sha256').update('a')
      try { signer.sign(bad as never) } catch { /* the second call is what is compared */ }
      return signer.sign(rsa.privateKey)
    })
  })

  it('is spent by a signature and by a verification', () => {
    same((api) => { const s = api.createSign('sha256'); s.sign(rsa.privateKey); return s.sign(rsa.privateKey) })
    same((api) => { const s = api.createSign('sha256'); s.sign(rsa.privateKey); return s.update('b') })
    same((api) => { const v = api.createVerify('sha256'); v.verify(rsa.publicKey, Buffer.alloc(256)); return v.verify(rsa.publicKey, Buffer.alloc(256)) })
  })
})

describe('the shape of Node\'s classes', () => {
  it('has Node\'s names, lengths and prototype members', () => {
    for (const api of [shim, nodeCrypto]) {
      expect([api.Sign.name, api.Verify.name, api.createSign.name, api.createVerify.name]).toEqual(['Sign', 'Verify', 'createSign', 'createVerify'])
      expect([api.createSign.length, api.createSign('sha1') instanceof api.Sign, api.createSign('sha1', { highWaterMark: 3 }).writableHighWaterMark]).toEqual([2, true, 3])
      expect(Object.keys((api.Sign as unknown as { prototype: object }).prototype)).toEqual(['_write', 'update', 'sign'])
      expect(Object.keys((api.Verify as unknown as { prototype: object }).prototype)).toEqual(['_write', 'update', 'verify'])
    }
  })

  it('takes what is written to it as data, in the encoding written', async () => {
    const signature = await new Promise<Buffer>((resolve) => {
      const signer = shim.createSign('sha256')
      signer.on('finish', () => { resolve(signer.sign(rsa.privateKey)) })
      signer.write('YWI=', 'base64')
      signer.end('6364', 'hex')
    })
    expect(signature.toString('hex')).toBe(nodeCrypto.sign('sha256', Buffer.from('abcd'), rsa.privateKey).toString('hex'))
    expect(shim.createVerify('sha256').update('YWJjZA==', 'base64').verify(rsa.publicKey, signature.toString('base64'), 'base64')).toBe(true)
  })
})

describe('a CryptoKey of crypto.webcrypto.subtle', () => {
  it('is the key of createSign and createVerify, and of createHmac', async () => {
    const pair = await page.webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
    const signature = shim.createSign('sha256').update('a').sign(pair.privateKey as never)
    expect(shim.createVerify('sha256').update('a').verify(pair.publicKey as never, signature)).toBe(true)
    const raw = Buffer.alloc(32, 7)
    const secret = await page.webcrypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign'])
    expect(shim.createHmac('sha256', secret as never).update('a').digest('hex')).toBe(nodeCrypto.createHmac('sha256', raw).update('a').digest('hex'))
  })
})
