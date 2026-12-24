// Ed25519 for `crypto.sign` and `crypto.verify` (RFC 8032, pure Ed25519, no context): OpenSSL's (../crypto-engine/).
// Signing is deterministic, so the bytes are Node's.

import { signMessage, verifyMessage } from '../crypto-engine/keys-pkey.js'
import type { OkpKey } from './crypto-key-encoding.js'
import { handleOf } from './crypto-key-handle.js'

/** The 64-byte signature of `message` by the key made of `seed`, whose public key is `publicKey`. */
export function signEd25519 (seed: Uint8Array, publicKey: Uint8Array, message: Uint8Array): Uint8Array {
  const key: OkpKey = { kind: 'ed25519', seed, publicKey }
  return signMessage(handleOf(key, true)!, message)
}

/** Whether `signature` is the signature of `message` by `publicKey`. */
export function verifyEd25519 (publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  const handle = handleOf({ kind: 'ed25519', publicKey } as OkpKey, false)
  return handle !== undefined && signature.length === 64 && verifyMessage(handle, message, signature)
}
