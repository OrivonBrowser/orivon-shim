// An SPKI or PKCS#8 key with bytes after it: Node reads the key and leaves the rest, which Chromium and this
// build's own decoder refuse.

import { readAsn1 } from '../crypto-asn1.js'

/** The first DER element of `bytes`, or `bytes` where they open with none. */
export function firstElement (bytes: Uint8Array): Uint8Array {
  try {
    return bytes.slice(0, readAsn1(bytes).end)
  } catch {
    return bytes
  }
}
