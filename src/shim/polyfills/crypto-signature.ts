// `crypto.createSign` / `createVerify` (and `Sign` / `Verify`) of the page: crypto-browserify's, which sign and verify
// an ECDSA signature in its DER form only. Node's `{ key, dsaEncoding: 'ieee-p1363' }` asks for the other form
// (r and s side by side, the one JWT ES256 and WebCrypto use), which that package ignores on a signature it makes and
// misreads on one it is given. Each call that asks for it is refused by name, before the package sees the key. The
// option is read from the key argument of the call, whatever the key is: Node ignores it for an RSA key and this does not.
// A key given as a `KeyObject` is turned into the PEM the package reads (crypto-key-args.ts) after that check. A public key
// OpenSSL runs no operation with (a crafted RSA key) makes `verify` answer false at once, as Node's does, instead of
// letting the package exponentiate by it. A key of an Edwards or Montgomery curve takes no part in a digest-and-sign
// call: the package fails on its type with a message of its own, so a call it fails on such a key ends with Node's two
// failures, one for the curves that sign with no digest (Ed25519, Ed448) and one for those that only agree on a secret
// (X25519, X448).

import cryptoBrowserify from 'crypto-browserify'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { asymmetricKeyArgument, publicKeyFailure, requireData } from './crypto-key-args.js'
import { keyKindOf } from './crypto-key-object.js'
import { OPENSSL, openssl } from './crypto-sign-failure.js'

interface Signature { sign?: (key: unknown, encoding?: string) => unknown, verify?: (key: unknown, signature: unknown, encoding?: string) => unknown }

function refuseP1363 (api: string, key: unknown): void {
  if (typeof key !== 'object' || key === null || (key as { dsaEncoding?: unknown }).dsaEncoding !== 'ieee-p1363') return
  throw refuseShim(
    api, 'unimplemented',
    `${api} does not support dsaEncoding 'ieee-p1363': a signature here is DER. Take the DER form, or use crypto.subtle, whose ECDSA signatures are r and s side by side.`
  )
}

/** What Node's Sign and Verify end with for a key of a curve of the kind `kind` names, or `undefined` for any other key. */
function curveKeyFailure (kind: string | undefined): Error | undefined {
  if (kind === 'ed25519' || kind === 'ed448') return codedError(Error, 'ERR_CRYPTO_UNSUPPORTED_OPERATION', 'Unsupported crypto operation')
  if (kind === 'x25519' || kind === 'x448') return openssl(OPENSSL.unsupportedKeyType).toSync()
  return undefined
}

/** The object `make` returns, its method `name` refusing the encoding before the package's own method runs. */
function guarded<T extends object> (make: (algorithm: string) => T, name: 'sign' | 'verify', api: string): (algorithm: string) => T {
  // A function and not an arrow: `new Sign(algorithm)` is how Node's class is called, and the package's own is one.
  return function (algorithm: string): T {
    const instance = make(algorithm)
    const own = (instance as Signature)[name] as (this: unknown, ...args: unknown[]) => unknown
    ;(instance as Record<string, unknown>)[name] = function (this: unknown, key: unknown, ...rest: unknown[]) {
      refuseP1363(api, key)
      // A KeyObject, or an options object holding one, is read as the PEM the package reads.
      const argument = asymmetricKeyArgument(key, name === 'sign' ? 'private' : 'public')
      if (name === 'verify' && publicKeyFailure(key, ['rsa', 'rsa-pss'], []) !== undefined) {
        requireData(rest[0], 'signature')
        return false
      }
      try {
        return Reflect.apply(own, this, [argument, ...rest])
      } catch (error) {
        // The package cannot take such a key at all, so its failure is read only once it has failed: a key of a curve is
        // named then, and a passphrase's key derivation is not run a second time on the way to a signature.
        const curveFailure = curveKeyFailure(keyKindOf(argument))
        if (curveFailure === undefined) throw error
        if (name === 'verify') requireData(rest[0], 'signature')
        throw curveFailure
      }
    }
    return instance
  }
}

export const createSign = guarded(cryptoBrowserify.createSign, 'sign', 'crypto.Sign#sign')
export const createVerify = guarded(cryptoBrowserify.createVerify, 'verify', 'crypto.Verify#verify')
// A function of its own each, so that `Sign` and `createSign` can carry different names.
export const Sign = guarded(cryptoBrowserify.createSign, 'sign', 'crypto.Sign#sign')
export const Verify = guarded(cryptoBrowserify.createVerify, 'verify', 'crypto.Verify#verify')
