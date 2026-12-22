// `translatePeerCertificate` is Node 24.11.1's own function, so each certificate it is given is answered as Node answers
// it: the `infoAccess` text becomes an object of arrays keyed by access method, a quoted value is read as a JSON string,
// the issuer chain is translated down to a certificate that issued itself, and a value that is no certificate is null.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { translatePeerCertificate } from '../tls-common.js'

const nodeTranslate = (createRequire(import.meta.url)('node:_tls_common') as { translatePeerCertificate: typeof translatePeerCertificate }).translatePeerCertificate

/** A certificate as the handle reports it: infoAccess is still the text the handle prints. */
function certificate (infoAccess?: string, issuer?: object | 'self'): Record<string, unknown> {
  const cert: Record<string, unknown> = { subject: { CN: 'a' }, valid_from: 'Jan  1 00:00:00 2024 GMT' }
  if (infoAccess !== undefined) cert.infoAccess = infoAccess
  if (issuer === 'self') cert.issuerCertificate = cert
  else if (issuer !== undefined) cert.issuerCertificate = issuer
  return cert
}

/** What the function answers, with the infoAccess objects shown as plain data and their missing prototype noted. */
function shape (value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  const seen = new Set<object>()
  const walk = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node
    if (seen.has(node)) return '[circular]'
    seen.add(node)
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(node)) out[key] = walk(entry)
    return { ...out, '[prototype]': Object.getPrototypeOf(node) === null ? 'null' : 'Object' }
  }
  return walk(value)
}

const TEXTS = [
  'OCSP - URI:http://ocsp.example\nCA Issuers - URI:http://ca.example/a.crt\n',
  'OCSP - URI:http://a.example\nOCSP - URI:http://b.example',
  'CA Issuers - URI:"http://q.example/\\"quoted\\""\n',
  'Key: "tab\\there"\nOther:plain',
  '',
  'no colon here',
  ':\n',
  'A:B:C\n',
  '__proto__:x\nconstructor:y\n'
]

describe('translatePeerCertificate answers what Node answers', () => {
  it.each(TEXTS.map((text) => [JSON.stringify(text), text] as const))('for the infoAccess text %s', (_name, text) => {
    const own = translatePeerCertificate(certificate(text))
    const theirs = nodeTranslate(certificate(text))
    expect(shape(own)).toEqual(shape(theirs))
  })

  it('reads the issuer chain, and stops at a certificate that issued itself', () => {
    const chain = (): Record<string, unknown> => certificate(TEXTS[0], certificate(TEXTS[2], certificate(TEXTS[1], 'self')))
    expect(shape(translatePeerCertificate(chain()))).toEqual(shape(nodeTranslate(chain())))
    const self = certificate(TEXTS[0], 'self')
    const translated = translatePeerCertificate(self) as { issuerCertificate: unknown }
    expect(translated.issuerCertificate).toBe(translated)
  })

  it('answers null for a value that is no certificate, and leaves a certificate with no infoAccess as it is', () => {
    for (const value of [null, undefined, 0, '', false]) expect([value, translatePeerCertificate(value as never)]).toEqual([value, nodeTranslate(value as never)])
    const plain = certificate()
    expect(translatePeerCertificate(plain)).toBe(plain)
    expect(nodeTranslate(certificate())).toEqual(plain)
  })

  it('returns the object it was given, edited in place, as Node does', () => {
    const own = certificate(TEXTS[0])
    expect(translatePeerCertificate(own)).toBe(own)
    expect(Object.getPrototypeOf(own.infoAccess)).toBeNull()
    expect({ ...(own.infoAccess as object) }).toEqual({ 'OCSP - URI': ['http://ocsp.example'], 'CA Issuers - URI': ['http://ca.example/a.crt'] })
  })
})
