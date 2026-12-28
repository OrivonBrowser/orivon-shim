// The JSON ./glue.c writes for a certificate, laid out as Node's `getPeerCertificate()` and `getCertificate()`
// lay one out.

import { Buffer } from 'buffer'
import { Undecided, infoAccessText, subjectAltNameText, translateInfoAccess } from '../polyfills/crypto-x509-names.js'

interface RawCertificate {
  ca: boolean
  subject: Array<[string, string]>
  issuer: Array<[string, string]>
  altNames?: string
  accessDescriptions?: string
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

/** Node's `subjectaltname` text. Names this build cannot read print as one empty DNS name, which matches no host. */
function altNames (value: Buffer): string {
  try { return subjectAltNameText(value) ?? 'DNS:' } catch (error) {
    if (error instanceof Undecided) return 'DNS:'
    throw error
  }
}

function accessObject (value: Buffer): Record<string, string[]> | undefined {
  try { return translateInfoAccess(infoAccessText(value)) } catch (error) {
    if (error instanceof Undecided) return undefined
    throw error
  }
}

function one (found: RawCertificate): PeerCertificateObject {
  const { altNames: names, accessDescriptions, ...rest } = found
  const out: Record<string, unknown> = { ...rest, subject: nameObject(found.subject), issuer: nameObject(found.issuer), raw: Buffer.from(found.raw, 'hex') }
  if (names !== undefined) out.subjectaltname = altNames(Buffer.from(names, 'hex'))
  if (accessDescriptions !== undefined) out.infoAccess = accessObject(Buffer.from(accessDescriptions, 'hex'))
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
