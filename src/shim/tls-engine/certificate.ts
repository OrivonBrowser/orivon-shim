// The JSON ./glue.c writes for a certificate, laid out as Node's `getPeerCertificate()` and `getCertificate()`
// lay one out.

import { Buffer } from 'buffer'

interface RawCertificate {
  ca: boolean
  subject: Array<[string, string]>
  issuer: Array<[string, string]>
  infoAccess?: string
  raw: string
  pubkey?: string
  [field: string]: unknown
}

export type PeerCertificateObject = Record<string, unknown> & { issuerCertificate?: PeerCertificateObject }

/** Node's name object: a field that occurs twice is an array. */
function nameObject (entries: ReadonlyArray<[string, string]>): Record<string, string | string[]> {
  const out = Object.create(null) as Record<string, string | string[]>
  for (const [field, value] of entries) {
    const held = out[field]
    if (held === undefined) out[field] = value
    else out[field] = Array.isArray(held) ? [...held, value] : [held, value]
  }
  return out
}

/** `OCSP - URI:http://...` lines as Node's `infoAccess` object. */
function accessObject (text: string): Record<string, string[]> {
  const out = Object.create(null) as Record<string, string[]>
  for (const line of text.split('\n')) {
    const at = line.indexOf(':')
    if (at < 0) continue
    const key = line.slice(0, at)
    ;(out[key] ??= []).push(line.slice(at + 1))
  }
  return out
}

function one (found: RawCertificate): PeerCertificateObject {
  const out: Record<string, unknown> = { ...found, subject: nameObject(found.subject), issuer: nameObject(found.issuer), raw: Buffer.from(found.raw, 'hex') }
  if (found.infoAccess !== undefined) out.infoAccess = accessObject(found.infoAccess)
  if (found.pubkey !== undefined) out.pubkey = Buffer.from(found.pubkey, 'hex')
  return out as PeerCertificateObject
}

/** The peer's certificate: `{}` when it presented none; with `detailed`, each links its `issuerCertificate`, a root to itself. */
export function peerCertificate (json: string, detailed: boolean): PeerCertificateObject {
  const chain = (JSON.parse(json) as RawCertificate[]).map(one)
  const [leaf] = chain
  if (leaf === undefined) return {}
  if (detailed) {
    for (let at = 0; at < chain.length; at++) {
      const next = chain[at + 1]
      if (next !== undefined) chain[at]!.issuerCertificate = next
    }
    const root = chain[chain.length - 1]!
    if (JSON.stringify(root.issuer) === JSON.stringify(root.subject)) root.issuerCertificate = root
  }
  return leaf
}

export function localCertificate (json: string): PeerCertificateObject {
  return one(JSON.parse(json) as RawCertificate)
}
