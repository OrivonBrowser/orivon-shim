// `publicEncrypt`, `privateDecrypt`, `privateEncrypt` and `publicDecrypt` (crypto-rsa-crypt.ts), held to Node's answers:
// each decrypts what the other encrypted, and fails with the same words, code and error stack.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Buffer as PageBuffer } from '../buffer.js'
import * as page from '../crypto.js'

type Api = typeof nodeCrypto
const shim = page as unknown as Api
const C = nodeCrypto.constants
const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const spki = publicKey.export({ format: 'pem', type: 'spki' }) as string
const pkcs8 = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
const message = PageBuffer.from('a message')
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')

function outcome (call: () => Uint8Array): unknown {
  try {
    return { value: hex(call()) }
  } catch (error) {
    const { name, code, message, library, reason, opensslErrorStack } = error as Error & Record<string, unknown>
    return { name, code, message, library, reason, opensslErrorStack }
  }
}

describe('RSA encryption over OpenSSL', () => {
  const options = [
    ['the default, OAEP with sha1', {}], ['OAEP with sha256 and a label', { oaepHash: 'sha256', oaepLabel: Buffer.from('label') }],
    ['PKCS#1 v1.5', { padding: C.RSA_PKCS1_PADDING }]
  ] as const

  it.each(options)('each side decrypts what the other encrypted: %s', (_name, extra) => {
    const fromPage = shim.publicEncrypt({ key: spki, ...extra }, message)
    expect(hex(nodeCrypto.privateDecrypt({ key: pkcs8, ...extra }, fromPage))).toBe(hex(message))
    const fromNode = nodeCrypto.publicEncrypt({ key: spki, ...extra }, message)
    expect(hex(shim.privateDecrypt({ key: pkcs8, ...extra }, PageBuffer.from(fromNode)))).toBe(hex(message))
  })

  it('encrypts with the private key as Node does, and recovers with either half', () => {
    const signed = shim.privateEncrypt(pkcs8, message)
    expect(hex(signed)).toBe(hex(nodeCrypto.privateEncrypt(pkcs8, message)))
    for (const key of [spki, pkcs8]) expect(hex(shim.publicDecrypt(key, signed))).toBe(hex(message))
  })

  it('takes a passphrase, and encrypts to the public half of a private key', () => {
    const locked = privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'secret' }) as string
    const made = shim.publicEncrypt({ key: locked, passphrase: 'secret' }, message)
    expect(hex(shim.privateDecrypt({ key: locked, passphrase: 'secret' }, made))).toBe(hex(message))
  })

  it('rejects a v1.5 ciphertext implicitly, with the bytes Node gives', () => {
    const wrong = PageBuffer.alloc(256, 1)
    const asked = { key: pkcs8, padding: C.RSA_PKCS1_PADDING }
    expect(hex(shim.privateDecrypt(asked, wrong))).toBe(hex(nodeCrypto.privateDecrypt(asked, wrong)))
  })

  const pss = nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength: 2048 })
  const ec = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'pem', type: 'spki' })
  const encrypted = nodeCrypto.publicEncrypt(spki, message)
  const signed = nodeCrypto.privateEncrypt(pkcs8, message)
  const short = Buffer.alloc(8, 1)
  const failures: ReadonlyArray<readonly [string, (api: Api) => Uint8Array]> = [
    ['too long for OAEP', (api) => api.publicEncrypt(spki, Buffer.alloc(300))],
    ['too long for v1.5', (api) => api.publicEncrypt({ key: spki, padding: C.RSA_PKCS1_PADDING }, Buffer.alloc(300))],
    ['too short for no padding', (api) => api.publicEncrypt({ key: spki, padding: C.RSA_NO_PADDING }, message)],
    ['a padding that is none', (api) => api.publicEncrypt({ key: spki, padding: 99 }, message)],
    ['PSS padding', (api) => api.publicEncrypt({ key: spki, padding: C.RSA_PKCS1_PSS_PADDING }, message)],
    ['a digest that is none', (api) => api.publicEncrypt({ key: spki, oaepHash: 'nope' }, message)],
    ['another label', (api) => api.privateDecrypt({ key: pkcs8, oaepLabel: Buffer.from('x') }, encrypted)],
    ['another digest', (api) => api.privateDecrypt({ key: pkcs8, oaepHash: 'sha256' }, encrypted)],
    ['a short ciphertext', (api) => api.privateDecrypt(pkcs8, short)],
    ['a long ciphertext', (api) => api.privateDecrypt(pkcs8, Buffer.alloc(300, 1))],
    ['privateEncrypt with OAEP', (api) => api.privateEncrypt({ key: pkcs8, padding: C.RSA_PKCS1_OAEP_PADDING }, message)],
    ['privateEncrypt of too much', (api) => api.privateEncrypt(pkcs8, Buffer.alloc(300))],
    ['publicDecrypt of no signature', (api) => api.publicDecrypt(spki, Buffer.alloc(256, 1))],
    ['publicDecrypt of a short one', (api) => api.publicDecrypt(spki, short)],
    ['an EC key', (api) => api.publicEncrypt(ec, message)],
    ['an RSA-PSS key to encrypt', (api) => api.publicEncrypt(pss.publicKey.export({ format: 'pem', type: 'spki' }), message)],
    ['an RSA-PSS key to privateEncrypt', (api) => api.privateEncrypt(pss.privateKey.export({ format: 'pem', type: 'pkcs8' }), message)],
    ['no key', (api) => api.publicEncrypt(undefined as never, message)],
    ['no buffer', (api) => api.publicEncrypt(spki, 5 as never)],
    ['a signature where the ciphertext goes', (api) => api.privateDecrypt(pkcs8, signed)]
  ]

  it.each(failures)('fails as Node does: %s', (_name, call) => {
    expect(outcome(() => call(shim))).toEqual(outcome(() => call(nodeCrypto)))
  })
})
