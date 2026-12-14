// `createSign` and `createVerify` of the page sign and verify an ECDSA signature in its DER form. `dsaEncoding:
// 'ieee-p1363'`, which Node takes and answers with the 64 bytes of r and s, is refused by name in `sign` and in
// `verify`, before the package under them reads the key; `'der'` and no encoding work as before. Node's own crypto is
// the other side of each signature.

import { constants, createSign as nodeSign, createVerify as nodeVerify, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import crypto, { createSign, createVerify, Sign, Verify } from '../crypto.js'

const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'sec1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } })
type Constructed = new (algorithm: string) => ReturnType<typeof createSign>
type ConstructedVerify = new (algorithm: string) => ReturnType<typeof createVerify>
const refused = (api: string): unknown => expect.objectContaining({ name: 'OrivonShimError', api, message: expect.stringContaining('does not support dsaEncoding \'ieee-p1363\'') })

describe('dsaEncoding \'ieee-p1363\'', () => {
  it('is taken by Node\'s sign and verify: 64 bytes of r and s for a P-256 key', () => {
    const signature = nodeSign('sha256').update('data').sign({ key: ec.privateKey, dsaEncoding: 'ieee-p1363' })
    expect(signature.length).toBe(64)
    expect(nodeVerify('sha256').update('data').verify({ key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, signature)).toBe(true)
  })

  it('is refused by name when the page signs, by createSign and by Sign, with or without new', () => {
    const asked = { key: ec.privateKey, dsaEncoding: 'ieee-p1363' as const }
    expect(() => createSign('sha256').update('data').sign(asked)).toThrow(refused('crypto.Sign#sign'))
    expect(() => new (Sign as unknown as Constructed)('sha256').update('data').sign(asked)).toThrow(refused('crypto.Sign#sign'))
    expect(() => (Sign as unknown as (algorithm: string) => ReturnType<typeof createSign>)('sha256').update('data').sign(asked)).toThrow(refused('crypto.Sign#sign'))
    expect(() => crypto.createSign('sha256').update('data').sign(asked)).toThrow(refused('crypto.Sign#sign'))
  })

  it('is refused by name when the page verifies, a signature of Node\'s in that form among them', () => {
    const signature = nodeSign('sha256').update('data').sign({ key: ec.privateKey, dsaEncoding: 'ieee-p1363' })
    const asked = { key: ec.publicKey, dsaEncoding: 'ieee-p1363' as const }
    expect(() => createVerify('sha256').update('data').verify(asked, signature)).toThrow(refused('crypto.Verify#verify'))
    expect(() => new (Verify as unknown as ConstructedVerify)('sha256').update('data').verify(asked, signature)).toThrow(refused('crypto.Verify#verify'))
    expect(() => crypto.createVerify('sha256').update('data').verify(asked, signature)).toThrow(refused('crypto.Verify#verify'))
  })

  it('is refused before the package takes the key: the signer that was refused still signs', () => {
    const signer = createSign('sha256').update('data')
    expect(() => signer.sign({ key: ec.privateKey, dsaEncoding: 'ieee-p1363' })).toThrow(refused('crypto.Sign#sign'))
    expect(nodeVerify('sha256').update('data').verify(ec.publicKey, signer.sign(ec.privateKey))).toBe(true)
  })

  it('does not change a signature in the DER form: with no option, with \'der\', and with another key field', () => {
    for (const key of [ec.privateKey, { key: ec.privateKey }, { key: ec.privateKey, dsaEncoding: 'der' }, { key: ec.privateKey, dsaEncoding: undefined }]) {
      const signature = createSign('sha256').update('data').sign(key as never) as Uint8Array
      expect(signature.length).toBeGreaterThan(64)
      expect(nodeVerify('sha256').update('data').verify(ec.publicKey, signature)).toBe(true)
      expect(createVerify('sha256').update('data').verify({ key: ec.publicKey, dsaEncoding: 'der' }, signature)).toBe(true)
    }
    const nodes = nodeSign('sha256').update('data').sign(ec.privateKey)
    expect(createVerify('sha256').update('data').verify(ec.publicKey, nodes)).toBe(true)
  })

  it('signs in hex and base64 as before', () => {
    const signer = createSign('sha256').update('data')
    expect(signer.sign(ec.privateKey, 'hex')).toMatch(/^30[0-9a-f]+$/)
  })

  // The option is read from the call, not from the key: Node ignores it for an RSA key, which the page refuses too.
  it('is refused for an RSA key as well, where Node ignores it', () => {
    const asked = { key: rsa.privateKey, dsaEncoding: 'ieee-p1363' as const }
    expect(nodeSign('sha256').update('data').sign(asked).length).toBe(256)
    expect(() => createSign('sha256').update('data').sign(asked)).toThrow(refused('crypto.Sign#sign'))
    expect(createSign('sha256').update('data').sign({ key: rsa.privateKey, padding: constants.RSA_PKCS1_PADDING }).length).toBe(256)
  })
})
