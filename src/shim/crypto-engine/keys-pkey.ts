// The operations that use a key, over the key engine. A key comes in as DER (PKCS#8 for a private key,
// SubjectPublicKeyInfo for a public one) and is held by the library until it is dropped. Which key may do what, and the
// errors Node gives for it, are the callers' (../polyfills/).

import { KeysFailure, keysEngine, type Scope } from './keys-engine.js'

/** The bytes of a 16384-bit modulus, the largest OpenSSL takes. */
const LARGEST_MODULUS = 2048
/** `RSA_NO_PADDING`. */
const NO_PADDING = 3
/** More than the largest signature (SLH-DSA's, under 50 kB). */
const SIGNATURE_ROOM = 1 << 16
/** More than the largest shared secret: a finite-field group of 16384 bits. */
const SECRET_ROOM = 2048

/** A key the library holds. */
export class KeyHandle {
  constructor (readonly pointer: number) {}
}

let dropped: FinalizationRegistry<number> | undefined

/** The key `der` holds, or `undefined` for bytes the library reads no key from. */
export function loadKey (der: Uint8Array, secret: boolean): KeyHandle | undefined {
  const engine = keysEngine()
  const pointer = engine.with((scope) => {
    const at = scope.word(scope.bytes(der))
    const { x } = scope
    return (secret ? x.d2i_AutoPrivateKey!(0, at, der.length) : x.d2i_PUBKEY!(0, at, der.length)) >>> 0
  })
  if (pointer === 0) {
    engine.takeErrors()
    return undefined
  }
  const handle = new KeyHandle(pointer)
  if (typeof FinalizationRegistry === 'function') {
    dropped ??= new FinalizationRegistry((key) => { keysEngine().exports.EVP_PKEY_free!(key) })
    dropped.register(handle, pointer)
  }
  return handle
}

/** `use` with a context of the key's. */
function withContext<T> (key: KeyHandle, use: (scope: Scope, context: number) => T): T {
  return keysEngine().with((scope) => {
    const { x } = scope
    return use(scope, scope.own('EVP_PKEY_CTX_new_from_pkey', x.EVP_PKEY_CTX_new_from_pkey!(0, key.pointer, 0), x.EVP_PKEY_CTX_free!))
  })
}

/**
 * RSA with no padding over a block as long as the modulus: the private operation is OpenSSL's blinded exponentiation,
 * and the caller does the encoding, which works on a digest and public values only.
 */
export function rsaRaw (key: KeyHandle, secret: boolean, block: Uint8Array): Uint8Array {
  return withContext(key, (scope, context) => {
    const { x } = scope
    scope.ok('init', secret ? x.EVP_PKEY_decrypt_init!(context) : x.EVP_PKEY_encrypt_init!(context))
    scope.ok('EVP_PKEY_CTX_set_rsa_padding', x.EVP_PKEY_CTX_set_rsa_padding!(context, NO_PADDING))
    const input = scope.bytes(block)
    return scope.output(block.length, secret ? 'EVP_PKEY_decrypt' : 'EVP_PKEY_encrypt', (out, length) =>
      secret ? x.EVP_PKEY_decrypt!(context, out, length, input, block.length) : x.EVP_PKEY_encrypt!(context, out, length, input, block.length))
  })
}

/** What one of RSA's four operations is asked to do. */
export interface RsaCrypt {
  readonly operation: 'encrypt' | 'decrypt' | 'sign' | 'verify_recover'
  /** OpenSSL's number for the padding. */
  readonly padding: number
  readonly oaepDigest?: string | undefined
  readonly label?: Uint8Array | undefined
}

/** Encryption, decryption, and the private-key encryption and public-key recovery, with OpenSSL's own padding. */
export function rsaCrypt (key: KeyHandle, { operation, padding, oaepDigest, label }: RsaCrypt, data: Uint8Array): Uint8Array {
  return withContext(key, (scope, context) => {
    const { x } = scope
    scope.ok('init', x[`EVP_PKEY_${operation}_init`]!(context))
    scope.ok('EVP_PKEY_CTX_set_rsa_padding', x.EVP_PKEY_CTX_set_rsa_padding!(context, padding))
    if (oaepDigest !== undefined) scope.ok('EVP_PKEY_CTX_set_rsa_oaep_md_name', x.EVP_PKEY_CTX_set_rsa_oaep_md_name!(context, scope.text(oaepDigest), 0))
    if (label !== undefined && label.length > 0) {
      // The context takes the buffer and frees it.
      const owned = x.CRYPTO_malloc!(label.length, 0, 0) >>> 0
      if (owned === 0) scope.fail('CRYPTO_malloc')
      scope.engine.heap().set(label, owned)
      if (x.EVP_PKEY_CTX_set0_rsa_oaep_label!(context, owned, label.length) !== 1) {
        x.CRYPTO_free!(owned, 0, 0)
        scope.fail('EVP_PKEY_CTX_set0_rsa_oaep_label')
      }
    }
    const input = scope.bytes(data)
    return scope.output(LARGEST_MODULUS, `EVP_PKEY_${operation}`, (out, length) => x[`EVP_PKEY_${operation}`]!(context, out, length, input, data.length))
  })
}

/** ECDSA over a digest already computed; the signature is DER. */
export function signHash (key: KeyHandle, hash: Uint8Array): Uint8Array {
  return withContext(key, (scope, context) => {
    const { x } = scope
    scope.ok('EVP_PKEY_sign_init', x.EVP_PKEY_sign_init!(context))
    const input = scope.bytes(hash)
    return scope.output(512, 'EVP_PKEY_sign', (out, length) => x.EVP_PKEY_sign!(context, out, length, input, hash.length))
  })
}

export function verifyHash (key: KeyHandle, hash: Uint8Array, signature: Uint8Array): boolean {
  return withContext(key, (scope, context) => {
    const { x } = scope
    scope.ok('EVP_PKEY_verify_init', x.EVP_PKEY_verify_init!(context))
    const valid = x.EVP_PKEY_verify!(context, scope.bytes(signature), signature.length, scope.bytes(hash), hash.length) === 1
    if (!valid) scope.engine.takeErrors()
    return valid
  })
}

/** A digest context for a signature that hashes for itself (Ed25519, Ed448), with its context string. */
function messageContext (scope: Scope, key: KeyHandle, sign: boolean, text: Uint8Array | undefined): number {
  const { x } = scope
  const md = scope.own('EVP_MD_CTX_new', x.EVP_MD_CTX_new!(), x.EVP_MD_CTX_free!)
  const params = text === undefined || text.length === 0 ? 0 : scope.params([['context-string', text]])
  const init = sign ? x.EVP_DigestSignInit_ex! : x.EVP_DigestVerifyInit_ex!
  scope.ok(sign ? 'EVP_DigestSignInit_ex' : 'EVP_DigestVerifyInit_ex', init(md, 0, 0, 0, 0, key.pointer, params))
  return md
}

export function signMessage (key: KeyHandle, data: Uint8Array, text?: Uint8Array): Uint8Array {
  return keysEngine().with((scope) => {
    const md = messageContext(scope, key, true, text)
    const input = scope.bytes(data)
    return scope.output(SIGNATURE_ROOM, 'EVP_DigestSign', (out, length) => scope.x.EVP_DigestSign!(md, out, length, input, data.length))
  })
}

export function verifyMessage (key: KeyHandle, data: Uint8Array, signature: Uint8Array, text?: Uint8Array): boolean {
  return keysEngine().with((scope) => {
    const md = messageContext(scope, key, false, text)
    const valid = scope.x.EVP_DigestVerify!(md, scope.bytes(signature), signature.length, scope.bytes(data), data.length) === 1
    if (!valid) scope.engine.takeErrors()
    return valid
  })
}

/** The shared secret of two keys, or `undefined` where OpenSSL derives none (a point of small order, say). */
export function deriveSecret (own: KeyHandle, peer: KeyHandle): Uint8Array | undefined {
  try {
    return withContext(own, (scope, context) => {
      const { x } = scope
      scope.ok('EVP_PKEY_derive_init', x.EVP_PKEY_derive_init!(context))
      scope.ok('EVP_PKEY_derive_set_peer', x.EVP_PKEY_derive_set_peer!(context, peer.pointer))
      return scope.output(SECRET_ROOM, 'EVP_PKEY_derive', (out, length) => x.EVP_PKEY_derive!(context, out, length))
    })
  } catch (error) {
    if (error instanceof KeysFailure) return undefined
    throw error
  }
}

/** SubjectPublicKeyInfo of a key, which OpenSSL computes for a private one that came without its public half. */
export function publicDer (key: KeyHandle): Uint8Array {
  return keysEngine().with((scope) => {
    const { x } = scope
    const length = x.i2d_PUBKEY!(key.pointer, 0)
    if (length <= 0) scope.fail('i2d_PUBKEY')
    const out = scope.room(length)
    x.i2d_PUBKEY!(key.pointer, scope.word(out))
    return scope.engine.copy(out, length)
  })
}
