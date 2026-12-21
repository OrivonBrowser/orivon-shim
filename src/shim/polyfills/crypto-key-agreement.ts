// `crypto.diffieHellman({ privateKey, publicKey }[, callback])`: the shared secret of two `KeyObject`s, for EC keys on one
// curve (the x coordinate of the private scalar times the public point, as long as the field) and for X25519 and X448 (RFC 7748).
// The arguments are checked in Node's order with Node's errors; a failure OpenSSL reports (keys on two curves, an
// X25519 or X448 point of small order) comes out as Node's error, thrown at the call or handed to the callback
// (crypto-sign-failure.ts). Not constant-time: README.md's Design notes on T26 say what grade `crypto` is.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { bigIntToBytes, bytesToBigInt } from './crypto-asn1.js'
import { decodePoint, multiply, x25519 } from './crypto-curves.js'
import type { AsymmetricKey } from './crypto-key-encoding.js'
import { x448Secret } from './crypto-pq-algorithms.js'
import { KeyObject, asymmetricKeyOf, invalidValue, wrongKeyObjectType, wrongType } from './crypto-key-object.js'
import { OPENSSL, openssl, runJob } from './crypto-sign-failure.js'

/** The key types Node's `diffieHellman` takes, as far as this build holds them: `dh` and the other curves are keys it cannot read. */
const AGREEING = new Set(['ec', 'x25519', 'x448'])

function secretOf (own: AsymmetricKey, theirs: AsymmetricKey): Uint8Array {
  if (own.kind === 'ec' && theirs.kind === 'ec') {
    if (own.curve !== theirs.curve) throw openssl(OPENSSL.mismatchingDomain)
    const point = decodePoint(theirs.curve, theirs.point)!
    const shared = multiply(own.curve, bytesToBigInt(own.d!), point.x, point.y)
    if (shared === undefined) throw openssl(OPENSSL.failedDerivation)
    return bigIntToBytes(shared.x, own.curve.size)
  }
  if (own.kind === 'x25519' && theirs.kind === 'x25519') {
    const secret = x25519(own.seed!, theirs.publicKey)
    // A point of small order gives all zeros, which OpenSSL refuses to hand out.
    if (secret.every((byte) => byte === 0)) throw openssl(OPENSSL.failedDerivation)
    return secret
  }
  if (own.kind === 'x448' && theirs.kind === 'x448') {
    const secret = x448Secret(own.seed!, theirs.publicKey)
    if (secret === undefined) throw openssl(OPENSSL.failedDerivation)
    return secret
  }
  throw openssl(OPENSSL.failedDerivation)
}

export function diffieHellman (options: unknown, callback?: unknown): Buffer | undefined {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) throw wrongType('options', 'of type object', options)
  if (callback !== undefined && typeof callback !== 'function') throw wrongType('callback', 'of type function', callback)
  const { privateKey, publicKey } = options as { privateKey?: unknown, publicKey?: unknown }
  if (!(privateKey instanceof KeyObject)) throw invalidValue('options.privateKey', privateKey)
  if (!(publicKey instanceof KeyObject)) throw invalidValue('options.publicKey', publicKey)
  if (privateKey.type !== 'private') throw wrongKeyObjectType(privateKey.type, 'private')
  if (publicKey.type !== 'public' && publicKey.type !== 'private') throw wrongKeyObjectType(publicKey.type, 'private or public')
  const own = asymmetricKeyOf(privateKey).key
  const theirs = asymmetricKeyOf(publicKey).key
  if (own.kind !== theirs.kind || !AGREEING.has(own.kind)) {
    throw codedError(Error, 'ERR_CRYPTO_INCOMPATIBLE_KEY', `Incompatible key types for Diffie-Hellman: ${own.kind} and ${theirs.kind}`)
  }
  return runJob(() => secretOf(own, theirs), (secret) => Buffer.from(secret), callback)
}
