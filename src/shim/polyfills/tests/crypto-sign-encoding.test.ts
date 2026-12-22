// `dsaEncoding` on `createSign` and `createVerify`: DER by default, and `'ieee-p1363'`, the 64 bytes of r and s a P-256
// signature has in a JWT, in both directions against Node's own crypto. An RSA key ignores it, as Node does.

import { constants, createSign as nodeSign, createVerify as nodeVerify, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import crypto, { createSign, createVerify, Sign, Verify } from '../crypto.js'

const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'sec1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } })
type Constructed = new (algorithm: string) => ReturnType<typeof createSign>
type Called = (algorithm: string) => ReturnType<typeof createSign>
type ConstructedVerify = new (algorithm: string) => ReturnType<typeof createVerify>
const p1363 = { key: ec.privateKey, dsaEncoding: 'ieee-p1363' as const }

describe('dsaEncoding \'ieee-p1363\'', () => {
  it('signs 64 bytes Node verifies, by createSign and by Sign, with or without new', () => {
    const signers = [createSign('sha256'), new (Sign as unknown as Constructed)('sha256'), (Sign as unknown as Called)('sha256'), crypto.createSign('sha256')]
    for (const signer of signers) {
      const signature = signer.update('data').sign(p1363)
      expect(signature.length).toBe(64)
      expect(nodeVerify('sha256').update('data').verify({ key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, signature)).toBe(true)
    }
  })

  it('verifies what Node signs in that form', () => {
    const signature = nodeSign('sha256').update('data').sign(p1363)
    const asked = { key: ec.publicKey, dsaEncoding: 'ieee-p1363' as const }
    for (const verifier of [createVerify('sha256'), new (Verify as unknown as ConstructedVerify)('sha256'), crypto.createVerify('sha256')]) {
      expect(verifier.update('data').verify(asked, signature)).toBe(true)
    }
    expect(createVerify('sha256').update('other').verify(asked, signature)).toBe(false)
  })

  it('leaves the DER form as it was: with no option, with \'der\', and with another key field', () => {
    for (const key of [ec.privateKey, { key: ec.privateKey }, { key: ec.privateKey, dsaEncoding: 'der' }, { key: ec.privateKey, dsaEncoding: undefined }]) {
      const signature = createSign('sha256').update('data').sign(key as never) as Uint8Array
      expect(signature.length).toBeGreaterThan(64)
      expect(nodeVerify('sha256').update('data').verify(ec.publicKey, signature)).toBe(true)
      expect(createVerify('sha256').update('data').verify({ key: ec.publicKey, dsaEncoding: 'der' }, signature)).toBe(true)
    }
  })

  it('is ignored by an RSA key, as Node ignores it', () => {
    const signature = createSign('sha256').update('data').sign({ key: rsa.privateKey, dsaEncoding: 'ieee-p1363', padding: constants.RSA_PKCS1_PADDING })
    expect(signature.toString('hex')).toBe(nodeSign('sha256').update('data').sign(rsa.privateKey).toString('hex'))
  })
})
