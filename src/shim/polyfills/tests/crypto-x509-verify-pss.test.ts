// `X509Certificate#verify` of a certificate signed with RSASSA-PSS, held to Node's: the algorithm's parameters are read as
// OpenSSL reads them (absent ones, a trailer other than 1, a mask algorithm other than MGF1 and a field it does not know
// each make the signature fail), and a mask digest that differs from the digest fails a signature made with the digest for both.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as M from './support/x509-maker.js'
import { nodeX509, outcome, pageX509 } from './support/x509-compare.js'

const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const rsaPublic = Uint8Array.from(rsa.publicKey.export({ type: 'spki', format: 'der' }))
const CN = '2.5.4.3'
const SHA256 = M.seq(M.oid('2.16.840.1.101.3.4.2.1'), M.nul())
const SHA1 = M.seq(M.oid('1.3.14.3.2.26'), M.nul())
const MGF1 = '1.2.840.113549.1.1.8'

/** A certificate for the RSA key, signed with PSS under `parameters` (none at all for `undefined`) by the digest and salt given; the mask digest is always the digest, as `crypto.sign` of an unrestricted key makes it. */
function pssCertificate (parameters: Uint8Array[] | undefined, saltLength = 20, digest = 'sha1'): Uint8Array {
  const algorithm = M.seq(M.oid('1.2.840.113549.1.1.10'), ...(parameters ?? []))
  const subject = M.name([{ oid: CN, value: 'x' }])
  const tbs = M.seq(M.ctx(0, M.int(2n)), M.int(1n), algorithm, subject, M.seq(M.time('260101000000Z'), M.time('360101000000Z')), subject, rsaPublic)
  return M.seq(tbs, algorithm, M.bits(nodeCrypto.sign(digest, tbs, { key: rsa.privateKey, padding: nodeCrypto.constants.RSA_PKCS1_PSS_PADDING, saltLength })))
}

const verdict = (X: typeof pageX509, der: Uint8Array): unknown => outcome(() => { const certificate = new X(der); return certificate.verify(certificate.publicKey) })

const CASES: Array<[string, Uint8Array, boolean]> = [
  ['no parameters', pssCertificate(undefined), false],
  ['empty parameters, which mean SHA-1, MGF1 with SHA-1 and a salt of 20', pssCertificate([M.seq()]), true],
  ['a trailer of 1', pssCertificate([M.seq(M.ctx(3, M.int(1n)))]), true],
  ['a trailer of 2', pssCertificate([M.seq(M.ctx(3, M.int(2n)))]), false],
  ['a mask algorithm that is not MGF1', pssCertificate([M.seq(M.ctx(0, SHA256), M.ctx(1, M.seq(M.oid('1.2.3.4'), SHA256)), M.ctx(2, M.int(32n)))], 32, 'sha256'), false],
  ['MGF1 with SHA-256 for SHA-256', pssCertificate([M.seq(M.ctx(0, SHA256), M.ctx(1, M.seq(M.oid(MGF1), SHA256)), M.ctx(2, M.int(32n)))], 32, 'sha256'), true],
  ['a mask digest other than the digest, signed with the digest for both', pssCertificate([M.seq(M.ctx(0, SHA256), M.ctx(1, M.seq(M.oid(MGF1), SHA1)), M.ctx(2, M.int(32n)))], 32, 'sha256'), false],
  ['a field [4] it does not know', pssCertificate([M.seq(M.ctx(4, M.int(1n)))]), false],
  ['a salt of 20 signed where the parameters say 0', pssCertificate([M.seq(M.ctx(2, M.int(0n)))]), false],
  ['a negative salt', pssCertificate([M.seq(M.ctx(2, M.int(-1n)))]), false],
  ['fields out of order', pssCertificate([M.seq(M.ctx(2, M.int(32n)), M.ctx(0, SHA256))], 32, 'sha256'), false],
  ['a hash that is not an object identifier', pssCertificate([M.seq(M.ctx(0, M.seq(M.nul())))]), false],
  ['a field [0] that holds two elements', pssCertificate([M.seq(M.ctx(0, SHA1, SHA1))]), false]
]

describe('X509Certificate#verify of an RSASSA-PSS certificate', () => {
  it.each(CASES)('answers as Node does for %s', (_label, der, verifies) => {
    const nodeAnswer = verdict(nodeX509, der)
    expect(verdict(pageX509, der)).toEqual(nodeAnswer)
    expect(nodeAnswer).toEqual({ returned: verifies })
  })
})
